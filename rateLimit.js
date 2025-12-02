// rateLimit.js - Redis-backed rate limiting for generation requests
const redis = require("redis");

let redisClient = null;
let redisConnected = false;

/**
 * Initialize Redis client (optional; if Redis is not available, falls back to in-memory)
 * @param {string} redisUrl - Redis connection string (e.g., "redis://localhost:6379")
 * @returns {Promise<void>}
 */
async function initRedis(redisUrl = null) {
  const url = redisUrl || process.env.REDIS_URL || "redis://localhost:6379";
  try {
    redisClient = redis.createClient({ url });
    
    // Only log errors after initial connection (avoid spam during connection attempts)
    redisClient.on("error", (err) => {
      if (redisConnected) {
        console.warn("⚠️ Redis error:", err.message);
      }
    });
    
    await redisClient.connect();
    redisConnected = true;
    console.log("✅ Redis connected for rate limiting");
  } catch (err) {
    redisConnected = false;
    console.warn("⚠️ Redis not available, falling back to in-memory rate limiting");
    redisClient = null;
  }
}

/**
 * Check and enforce rate limit for a key (e.g., IP or user ID)
 * @param {string} key - Identifier (IP, user ID, chat ID, etc.)
 * @param {number} limitPerMinute - Max requests per minute
 * @returns {Promise<boolean>} true if allowed, false if rate-limited
 */
async function checkRateLimit(key, limitPerMinute = 1) {
  const windowMs = 60 * 1000; // 1 minute
  const now = Date.now();
  const windowStart = now - windowMs;

  if (redisClient) {
    try {
      const redisKey = `rl:${key}`;
      const count = await redisClient.zCount(redisKey, windowStart, now);
      if (count >= limitPerMinute) return false;
      await redisClient.zAdd(redisKey, { score: now, member: `${now}-${Math.random()}` });
      await redisClient.expire(redisKey, 60);
      return true;
    } catch (err) {
      console.warn("⚠️ Redis rate limit check failed, allowing request:", err.message);
      return true;
    }
  } else {
    // Fallback: in-memory rate limiting (resets on server restart)
    if (!global.inMemoryRateLimiter) {
      global.inMemoryRateLimiter = new Map();
    }
    const requests = global.inMemoryRateLimiter.get(key) || [];
    const recent = requests.filter((ts) => ts > windowStart);
    if (recent.length >= limitPerMinute) return false;
    recent.push(now);
    global.inMemoryRateLimiter.set(key, recent);
    return true;
  }
}

/**
 * Get remaining requests for a key
 * @param {string} key
 * @param {number} limitPerMinute
 * @returns {Promise<number>} requests remaining
 */
async function getRemainingRequests(key, limitPerMinute = 1) {
  const windowMs = 60 * 1000;
  const now = Date.now();
  const windowStart = now - windowMs;

  if (redisClient) {
    try {
      const redisKey = `rl:${key}`;
      const count = await redisClient.zCount(redisKey, windowStart, now);
      return Math.max(0, limitPerMinute - count);
    } catch (err) {
      return limitPerMinute;
    }
  } else {
    if (!global.inMemoryRateLimiter) return limitPerMinute;
    const requests = global.inMemoryRateLimiter.get(key) || [];
    const recent = requests.filter((ts) => ts > windowStart);
    return Math.max(0, limitPerMinute - recent.length);
  }
}

/**
 * Close Redis connection
 * @returns {Promise<void>}
 */
async function closeRedis() {
  if (redisClient) {
    await redisClient.quit();
    redisClient = null;
  }
}

module.exports = { initRedis, checkRateLimit, getRemainingRequests, closeRedis };
