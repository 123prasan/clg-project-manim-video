// db.js
const sqlite3 = require('sqlite3').verbose();
// Changed db name to be more descriptive
const db = new sqlite3.Database('./manim_chat.db'); 

/**
 * Creates the database tables if they don't exist.
 */
function initDb() {
  db.serialize(() => {
    // 1. Create Users table
    db.run(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL
      )
    `);
    
    // 2. Create Chat History table, now linked to users
    db.run(`
      CREATE TABLE IF NOT EXISTS chat_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        sender TEXT NOT NULL,
        message_type TEXT NOT NULL,
        content TEXT NOT NULL,
        timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(user_id) REFERENCES users(id)
      )
    `);
  });
  console.log('✅ Database initialized with user and chat tables.');
}

/**
 * Creates a new user.
 * @param {string} username
 * @param {string} passwordHash
 * @returns {Promise<object>} The newly created user object.
 */
function createUser(username, passwordHash) {
  return new Promise((resolve, reject) => {
    db.run("INSERT INTO users (username, password_hash) VALUES (?, ?)", [username, passwordHash], function (err) {
      if (err) {
        reject(err);
      } else {
        // *** CRITICAL CHANGE ***
        // Return the new user's ID and username.
        // This is required by the /register route to create a JWT.
        resolve({ id: this.lastID, username: username });
      }
    });
  });
}

/**
 * Finds a user by their username.
 * @param {string} username
 * @returns {Promise<object | undefined>}
 */
function findUserByUsername(username) {
  return new Promise((resolve, reject) => {
    db.get("SELECT * FROM users WHERE username = ?", [username], (err, row) => {
      if (err) {
        reject(err);
      } else {
        resolve(row);
      }
    });
  });
}

/**
 * Gets all messages for a specific user.
 * @param {number} userId
 * @returns {Promise<Array<object>>}
 */
function getHistory(userId) {
  return new Promise((resolve, reject) => {
    db.all("SELECT * FROM chat_history WHERE user_id = ? ORDER BY timestamp ASC", [userId], (err, rows) => {
      if (err) {
        reject(err);
      } else {
        resolve(rows);
      }
    });
  });
}

/**
 * Adds a new message for a specific user.
 * @param {number} userId
 * @param {'user' | 'bot'} sender
 * @param {'text' | 'video' | 'error'} messageType
 * @param {string} content
 * @returns {Promise<void>}
 */
function addMessage(userId, sender, messageType, content) {
  return new Promise((resolve, reject) => {
    db.run(
      "INSERT INTO chat_history (user_id, sender, message_type, content) VALUES (?, ?, ?, ?)",
      [userId, sender, messageType, content],
      function (err) {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      }
    );
  });
}

module.exports = { initDb, createUser, findUserByUsername, getHistory, addMessage };