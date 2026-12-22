require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { createServer } = require('http');
const { initWebSocket } = require('./websocket');
const db = require('./database');
const authRoutes = require('./routes/auth');
const machineRoutes = require('./routes/machines');
const agentRoutes = require('./routes/agents');
const terminalRoutes = require('./routes/terminal');
const auditRoutes = require('./routes/audit');
const migrateRoutes = require('./routes/migrate');
const discoveryRoutes = require('./routes/discovery');
const { authenticateToken } = require('./middleware/auth');
const { resolveCorsOrigin, warnWildcardCors } = require('./utils/cors');

const app = express();
const httpServer = createServer(app);

// Fail fast on missing/weak secrets — never run with defaults in production.
// JWT_SECRET signs tokens AND (legacy) encrypts SSH credentials; CREDENTIAL_KEY
// is the preferred dedicated key for credential encryption (see utils/crypto.js).
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  console.error('FATAL: JWT_SECRET must be set and at least 32 characters.');
  console.error('Generate one with: openssl rand -hex 32');
  process.exit(1);
}

// Trust proxy (required when behind nginx/docker)
app.set('trust proxy', 1);

// Security middleware
app.use(helmet());
warnWildcardCors(process.env.CORS_ORIGIN, process.env.NODE_ENV);
app.use(cors({
  origin: resolveCorsOrigin(process.env.CORS_ORIGIN),
  credentials: true
}));

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // limit each IP to 100 requests per windowMs
  standardHeaders: true,
  legacyHeaders: false,
  // Skip rate limiting if no IP can be determined
  skip: (req) => !req.ip
});
app.use('/api/auth', limiter);

// Stricter rate limit for agent endpoints (heartbeat/register/discovery).
// Agents talk every 30-60s; this only stops token brute-forcing and floods.
const agentLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => !req.ip
});
app.use('/api/agents', agentLimiter);

// Body parsing
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Health check (public)
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// API routes
app.use('/api/auth', authRoutes);
app.use('/api/machines', authenticateToken, machineRoutes);
// Agent routes use their own authentication (not JWT)
app.use('/api/agents', agentRoutes);

// Terminal routes - all require JWT authentication.
// Sessions are bound to the creating user (see routes/terminal.js); the
// sessionId is an opaque identifier, not a bearer token.
app.use('/api/terminal', authenticateToken, terminalRoutes);

app.use('/api/audit', authenticateToken, auditRoutes);
app.use('/api/migrate', authenticateToken, migrateRoutes);
app.use('/api/discovery', discoveryRoutes); // Mixed auth: agents use token, UI uses JWT

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('Error:', err);
  res.status(err.status || 500).json({
    error: err.message || 'Internal server error',
    ...(process.env.NODE_ENV === 'development' && { stack: err.stack })
  });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

// Initialize database and start server
const PORT = process.env.PORT || 5000;

async function start() {
  try {
    // Initialize database
    await db.initialize();
    console.log('✓ Database initialized');

    // Initialize WebSocket
    initWebSocket(httpServer);
    console.log('✓ WebSocket server initialized');

    // Start HTTP server
    httpServer.listen(PORT, () => {
      console.log(`✓ AtlasNode Control Server running on port ${PORT}`);
      console.log(`  Environment: ${process.env.NODE_ENV || 'development'}`);
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
}

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('SIGTERM received, shutting down gracefully...');
  httpServer.close(() => {
    db.close();
    process.exit(0);
  });
});

start();

