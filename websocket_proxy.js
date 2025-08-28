// A simple Node.js WebSocket proxy with a terminal interface for managing connections.

const WebSocket = require('ws');
const http = require('http');
const crypto = require('crypto');
const url = require('url');

// --- CONFIGURATION ---
// The URL of your actual WebSocket server.
const TARGET_WS_URL = 'wss://ws.example.com/';
// The port the proxy will listen on for incoming client connections.
const PROXY_PORT = 8080;
// ---------------------

// A map to store all active connections (both client and target).
// Use a unique ID for each pair of connections.
const connections = new Map();

// A global variable to store the ID of the repeating scheduled task.
let repeatingIntervalId = null;

// The main server objects, which will be initialized in the startServer function.
let server;
let wss;

// --- PROXY LOGIC ---
const startServer = (port) => {
  // Create a new HTTP server that will handle WebSocket upgrade requests.
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('WebSocket proxy server is running.');
  });

  // Create the WebSocket server that listens for incoming client connections.
  wss = new WebSocket.Server({ server });

  wss.on('connection', (ws, req) => {
    // Generate a unique ID for this connection pair.
    const connectionId = crypto.randomUUID();

    console.log(`\nNew client connection received. ID: ${connectionId}`);

    // Create a new headers object and populate it with the headers from the original request.
    const headers = {};

    // Forward all critical headers from the client's request to the target server.
    ['host', 'connection', 'user-agent', 'upgrade', 'origin', 'sec-websocket-version', 'sec-websocket-key', 'sec-websocket-extensions'].forEach(headerName => {
      if (req.headers[headerName]) {
        headers[headerName] = req.headers[headerName];
      }
    });

    // The 'Host' header needs to be the target server's host.
    const parsedTargetUrl = url.parse(TARGET_WS_URL);
    headers.Host = parsedTargetUrl.host;

    // Combine the base target URL with the path and querystring from the client's request.
    const targetUrl = url.resolve(TARGET_WS_URL, req.url);

    console.log('Headers being sent to target:', headers);
    console.log('Full target URL:', targetUrl);

    // Handle self-signed or invalid certificates for secure connections.
    const options = { headers };
    if (targetUrl.startsWith('wss')) {
      options.rejectUnauthorized = false;
    }

    // Create a new WebSocket connection to the target server, forwarding the headers and options.
    const targetWs = new WebSocket(targetUrl, options);

    // Store the connection pair in our map for easy access.
    connections.set(connectionId, {
      client: ws,
      target: targetWs,
      timestamp: new Date().toISOString()
    });

    // --- EVENT HANDLERS ---
    // Forward messages from the client to the target server.
    ws.on('message', (message) => {
      if (targetWs.readyState === WebSocket.OPEN) {
        targetWs.send(message);
      }
    });

    // Forward messages from the target server back to the client.
    targetWs.on('message', (message) => {
      // Convert the message to a string.
      // This ensures it is sent as a text WebSocket message to the client rather than binary.
      // TODO: We may want to make this configurable?
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(message.toString('utf8'));
      }
    });

    // Handle disconnections from either client or target server.
    // If the client closes the connection, close the target connection too.
    ws.on('close', () => {
      console.log(`\nClient with ID ${connectionId} disconnected.`);
      if (targetWs.readyState === WebSocket.OPEN) {
        targetWs.close();
      }
      connections.delete(connectionId);
    });

    // If the target closes the connection, close the client connection too.
    targetWs.on('close', () => {
      console.log(`\nTarget with ID ${connectionId} disconnected.`);
      if (ws.readyState === WebSocket.OPEN) {
        ws.close();
      }
      connections.delete(connectionId);
    });

    // Handle errors.
    ws.on('error', (error) => {
      console.error(`\nClient connection error for ID ${connectionId}:`, error.message);
    });

    targetWs.on('error', (error) => {
      console.error(`\nTarget connection error for ID ${connectionId}:`, error.message);
    });
  });

  server.listen(port, () => {
    console.log(`Proxy server is listening on port ${port}`);
  });

  return { server, wss, connections };
};

// --- TERMINAL INTERFACE ---
const showHelp = () => {
  console.log('\nAvailable commands:');
  console.log(' - "help": Shows this list of commands.');
  console.log(' - "list": Lists all active connections.');
  console.log(' - "close <ID | first>": Performs a clean close on a connection.');
  console.log(' - "disconnect <ID | first>": Forcefully terminates a connection.');
  console.log(' - "schedule <close | disconnect> <seconds> | random repeating": Schedules a connection action on the "first" connection every X seconds.');
  console.log(' - "unschedule repeating": Cancels the repeating scheduled action.');
  console.log(' - "exit": Closes the server and all connections.');
}

// Check if the script is being run directly.
if (require.main === module) {
  startServer(PROXY_PORT);

  console.log('--- WebSocket Proxy Server ---');
  console.log(`Listening for clients on ws://localhost:${PROXY_PORT}`);
  console.log(`Proxying connections to: ${TARGET_WS_URL}`);
  showHelp();

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (data) => {
    const input = data.trim();
    const [command, action, arg2, arg3] = input.split(' ');

    const getTargetId = (identifier) => {
      if (identifier === 'first') {
        return connections.keys().next().value;
      }
      return identifier;
    };

    const performAction = (actionType, connId) => {
      const connToActOn = connections.get(connId);
      if (!connToActOn) {
        console.log(`\nNo active connection found with ID ${connId} to perform action. Perhaps it already closed?`);
        return;
      }
      if (actionType === 'close') {
        connToActOn.client.close();
        console.log(`\nConnection with ID ${connId} has been closed.`);
      } else if (actionType === 'disconnect') {
        connToActOn.client.terminate();
        console.log(`\nConnection with ID ${connId} has been forcefully terminated.`);
      }
    };

    switch (command) {
      case 'help':
        showHelp();
        break;
      case 'list':
        if (connections.size === 0) {
          console.log('\nNo active connections.');
        } else {
          console.log('\n--- Active Connections ---');
          connections.forEach((conn, id) => {
            console.log(`ID: ${id}`);
            console.log(`  Client State: ${conn.client.readyState === WebSocket.OPEN ? 'OPEN' : 'CLOSED'}`);
            console.log(`  Target State: ${conn.target.readyState === WebSocket.OPEN ? 'OPEN' : 'CLOSED'}`);
            console.log(`  Connected At: ${conn.timestamp}`);
            console.log('---------------------------');
          });
          if (repeatingIntervalId) {
              console.log('\n--- Repeating Task ---');
              console.log(`A repeating task is scheduled. Unschedule with "unschedule repeating".`);
          }
        }
        break;
      case 'close':
        const closeId = getTargetId(action);
        if (closeId) {
          performAction('close', closeId);
        } else {
          console.log('\nPlease provide a connection ID or "first" to close (e.g., "close <ID>" or "close first").');
        }
        break;
      case 'disconnect':
        const disconnectId = getTargetId(action);
        if (disconnectId) {
          performAction('disconnect', disconnectId);
        } else {
          console.log('\nPlease provide a connection ID or "first" to disconnect (e.g., "disconnect <ID>" or "disconnect first").');
        }
        break;
      case 'schedule':
        if (action !== 'close' && action !== 'disconnect') {
          console.log('\nInvalid action. Must be "close" or "disconnect".');
          break;
        }
        let timeInSeconds = parseInt(arg2, 10);
        let scheduleType = arg3;

        if (arg2 === 'random') {
          timeInSeconds = Math.floor(Math.random() * 20) + 1; // Random time between 1 and 20 seconds
          scheduleType = arg3;
        } else if (isNaN(timeInSeconds) || timeInSeconds <= 0) {
          console.log('\nInvalid time. Must be a positive number or "random".');
          break;
        }

        if (scheduleType === 'repeating') {
          if (repeatingIntervalId) {
            console.log('\nA repeating task is already scheduled. Please unschedule it first.');
          } else {
            console.log(`\nScheduling a repeating "${action}" for the "first" connection every ${timeInSeconds} seconds.`);
            repeatingIntervalId = setInterval(() => {
              const firstConnId = getTargetId('first');
              if (firstConnId) {
                  performAction(action, firstConnId);
              } else {
                  console.log('\nNo connections available to perform scheduled action. Will continue to wait...');
              }
            }, timeInSeconds * 1000);
          }
        } else {
          const scheduleId = getTargetId(arg2); // For single, scheduled tasks, we still use the ID
          if (!scheduleId) {
              console.log('\nPlease provide a connection ID or "first" for a single scheduled action.');
              break;
          }
          console.log(`\nScheduling a single "${action}" for connection ID ${scheduleId} in ${timeInSeconds} seconds.`);
          setTimeout(() => performAction(action, scheduleId), timeInSeconds * 1000);
        }
        break;
      case 'unschedule':
        if (action === 'repeating') {
          if (repeatingIntervalId) {
            clearInterval(repeatingIntervalId);
            repeatingIntervalId = null;
            console.log('\nRepeating task has been cancelled.');
          } else {
            console.log('\nNo repeating task is currently scheduled.');
          }
        } else {
          console.log('\nTo unschedule the repeating task, use "unschedule repeating".');
        }
        break;
      case 'exit':
        console.log('\nClosing all connections and shutting down server.');
        wss.clients.forEach(client => client.close());
        server.close(() => {
          console.log('Server shut down successfully.');
          process.exit(0);
        });
        break;
      default:
        console.log('\nUnknown command. Please use "help", "list", "close", "disconnect", "schedule", "unschedule", or "exit".');
        break;
    }
  });
}

// Export the server and other objects for testing.
module.exports = { startServer, connections, wss, server };
