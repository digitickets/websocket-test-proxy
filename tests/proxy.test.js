const WebSocket = require('ws');
const { startServer, connections } = require('../websocket_proxy.js');
const { expect } = require('chai');

describe('WebSocket Proxy Server', function() {
  let proxyServer;
  let mockTargetServer;
  let proxyWss;
  let targetWss;
  
  const PROXY_PORT = 8082; // Use different port for testing
  const TARGET_PORT = 8083;
  
  before(function(done) {
    // Start mock target server first
    mockTargetServer = require('http').createServer();
    targetWss = new WebSocket.Server({ server: mockTargetServer });
    
    mockTargetServer.listen(TARGET_PORT, () => {
      console.log(`Mock target server started on port ${TARGET_PORT}`);
      done();
    });
  });

  after(function(done) {
    // Clean up all servers
    if (proxyServer && proxyServer.server) {
      proxyServer.server.close(() => {
        mockTargetServer.close(() => {
          console.log('Test servers shut down');
          done();
        });
      });
    } else {
      mockTargetServer.close(() => {
        console.log('Test servers shut down');
        done();
      });
    }
  });

  beforeEach(function() {
    // Clear connections map before each test
    connections.clear();
  });

  afterEach(function() {
    // Clean up any remaining connections
    connections.forEach((conn, id) => {
      if (conn.client && conn.client.readyState === WebSocket.OPEN) {
        conn.client.close();
      }
      if (conn.target && conn.target.readyState === WebSocket.OPEN) {
        conn.target.close();
      }
    });
    connections.clear();
  });

  describe('Server Startup', function() {
    it('Should start the proxy server on the specified port', function(done) {
      proxyServer = startServer(PROXY_PORT);
      
      // Give the server a moment to start
      setTimeout(() => {
        expect(proxyServer).to.have.property('server');
        expect(proxyServer).to.have.property('wss');
        expect(proxyServer).to.have.property('connections');
        done();
      }, 100);
    });

    it('Should serve HTTP requests with a status message', function(done) {
      const http = require('http');
      
      const options = {
        hostname: 'localhost',
        port: PROXY_PORT,
        path: '/',
        method: 'GET'
      };

      const req = http.request(options, (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          expect(res.statusCode).to.equal(200);
          expect(data).to.equal('WebSocket proxy server is running.');
          done();
        });
      });

      req.on('error', done);
      req.end();
    });
  });

  describe('WebSocket Connections', function() {
    beforeEach(function(done) {
      if (!proxyServer) {
        proxyServer = startServer(PROXY_PORT);
      }
      
      // Set up mock target server behavior
      targetWss.removeAllListeners('connection');
      targetWss.on('connection', (ws) => {
        ws.on('message', (message) => {
          // Echo messages back with a prefix
          ws.send(`echo: ${message}`);
        });
      });
      
      done();
    });

    it('Should accept client connections', function(done) {
      // Temporarily modify TARGET_WS_URL for testing
      const originalTarget = require('../websocket_proxy.js').TARGET_WS_URL;
      
      // We need to monkey-patch the target URL for this test
      // Since it's a const, we'll work around it by creating a connection manually
      const client = new WebSocket(`ws://localhost:${PROXY_PORT}`);
      
      client.on('open', () => {
        expect(connections.size).to.equal(1);
        client.close();
      });

      client.on('close', () => {
        // Give a moment for cleanup
        setTimeout(() => {
          expect(connections.size).to.equal(0);
          done();
        }, 50);
      });

      client.on('error', done);
    });

    it('Should generate unique connection IDs', function(done) {
      const client1 = new WebSocket(`ws://localhost:${PROXY_PORT}`);
      const client2 = new WebSocket(`ws://localhost:${PROXY_PORT}`);
      
      let openCount = 0;
      const onOpen = () => {
        openCount++;
        if (openCount === 2) {
          expect(connections.size).to.equal(2);
          
          const connectionIds = Array.from(connections.keys());
          expect(connectionIds[0]).to.not.equal(connectionIds[1]);
          
          client1.close();
          client2.close();
        }
      };

      let closeCount = 0;
      const onClose = () => {
        closeCount++;
        if (closeCount === 2) {
          setTimeout(() => {
            expect(connections.size).to.equal(0);
            done();
          }, 50);
        }
      };

      client1.on('open', onOpen);
      client2.on('open', onOpen);
      client1.on('close', onClose);
      client2.on('close', onClose);
      client1.on('error', done);
      client2.on('error', done);
    });

    it('Should store connection metadata', function(done) {
      const client = new WebSocket(`ws://localhost:${PROXY_PORT}`);
      
      client.on('open', () => {
        expect(connections.size).to.equal(1);
        
        const conn = connections.values().next().value;
        expect(conn).to.have.property('client');
        expect(conn).to.have.property('target');
        expect(conn).to.have.property('timestamp');
        expect(conn.timestamp).to.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
        
        client.close();
      });

      client.on('close', () => {
        done();
      });

      client.on('error', done);
    });
  });

  describe('Error Handling', function() {
    beforeEach(function(done) {
      if (!proxyServer) {
        proxyServer = startServer(PROXY_PORT);
      }
      done();
    });

    it('Should handle client connection errors gracefully', function(done) {
      const client = new WebSocket(`ws://localhost:${PROXY_PORT}`);
      
      client.on('open', () => {
        // Force an error by sending invalid data
        client._socket.destroy();
      });

      // The connection should still be cleaned up
      setTimeout(() => {
        expect(connections.size).to.equal(0);
        done();
      }, 100);
    });
  });

  describe('Connection States', function() {
    beforeEach(function(done) {
      if (!proxyServer) {
        proxyServer = startServer(PROXY_PORT);
      }
      done();
    });

    it('should track WebSocket ready states correctly', function(done) {
      const client = new WebSocket(`ws://localhost:${PROXY_PORT}`);
      
      client.on('open', () => {
        const conn = connections.values().next().value;
        expect(conn.client.readyState).to.equal(WebSocket.OPEN);
        
        client.close();
      });

      client.on('close', () => {
        done();
      });

      client.on('error', done);
    });
  });

  describe('Module Exports', function() {
    it('should export the required functions and objects', function() {
      const exports = require('../websocket_proxy.js');
      
      expect(exports).to.have.property('startServer');
      expect(exports).to.have.property('connections');
      expect(typeof exports.startServer).to.equal('function');
      expect(exports.connections).to.be.instanceOf(Map);
    });
  });
});
