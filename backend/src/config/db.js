const mysql = require('mysql2/promise');
const env = require('./env');
const logger = require('../utils/logger');

// database settings
const pool = mysql.createPool({
  host: env.db.host,
  port: env.db.port,
  user: env.db.user,
  password: env.db.password,
  database: env.db.database,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  // read dates as UTC
  timezone: 'Z',
});

// set session time zone to UTC
pool.on('connection', (connection) => {
  connection.query("SET time_zone = '+00:00'", (err) => {
    if (err) logger.error('Could not set session time_zone to UTC:', err.message);
  });
});

// log pool errors
pool.on('error', (err) => {
  logger.error('Database pool error:', err);
});

module.exports = pool;
