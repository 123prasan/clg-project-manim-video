// db.js
const sqlite3 = require('sqlite3').verbose();
// Use a new DB file to avoid conflicts with the old user-based one
const db = new sqlite3.Database('./manim_anon_chat.db'); 

/**
 * Creates the database table if it doesn't exist.
 */
function initDb() {
  db.run(`
    CREATE TABLE IF NOT EXISTS chat_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      sender TEXT NOT NULL,
      message_type TEXT NOT NULL,
      content TEXT NOT NULL,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  console.log('✅ Database initialized for anonymous chat.');
}

/**
 * Gets all messages for a specific chat session.
 * @param {string} chatId
 * @returns {Promise<Array<object>>}
 */
function getHistory(chatId) {
  return new Promise((resolve, reject) => {
    db.all("SELECT * FROM chat_history WHERE chat_id = ? ORDER BY timestamp ASC", [chatId], (err, rows) => {
      if (err) {
        reject(err);
      } else {
        resolve(rows);
      }
    });
  });
}

/**
 * Adds a new message for a specific chat session.
 * @param {string} chatId
 * @param {'user' | 'bot'} sender
 * @param {'text' | 'video' | 'error'} messageType
 * @param {string} content
 * @returns {Promise<void>}
 */
function addMessage(chatId, sender, messageType, content) {
  return new Promise((resolve, reject) => {
    db.run(
      "INSERT INTO chat_history (chat_id, sender, message_type, content) VALUES (?, ?, ?, ?)",
      [chatId, sender, messageType, content],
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

// Export only the functions we need
module.exports = { initDb, getHistory, addMessage };