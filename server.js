const express = require("express");
const websocket = require("ws");
const ejs = require("ejs");
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const { v4: uuidv4 } = require("uuid");
const { GoogleGenerativeAI } = require("@google/generative-ai");
const dotenv = require("dotenv");
const http = require('http');
const url = require('url');

// --- AUTH IMPORTS ---
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

// --- DB IMPORTS (USING USERNAME) ---
const { initDb, findUserByUsername, createUser, getHistory, addMessage } = require('./db.js');

dotenv.config();

// --- SECRET KEY ---
const JWT_SECRET = process.env.JWT_SECRET || "your-super-secret-key-fallback";
if (JWT_SECRET === "your-super-secret-key-fallback") {
  console.warn("⚠️ WARNING: Using default JWT_SECRET. Set this in your .env file!");
}

// --- CONFIGURATION ---
const MAX_FILE_AGE_MS = 3600 * 1000; // 1 hour
const TEMP_DIR = path.join(__dirname, "temp");
const VIDEO_DIR = path.join(__dirname, "public/videos");

// --- EXPRESS APP SETUP ---
const app = express();
app.set("view engine", "ejs");
app.use(express.static(path.join(__dirname, "public")));
app.set("views", path.join(__dirname, "views"));
app.use(express.json()); 

fs.mkdirSync(TEMP_DIR, { recursive: true });
fs.mkdirSync(VIDEO_DIR, { recursive: true });

// --- SERVER & DB STARTUP ---
const server = http.createServer(app); 

server.listen(5000, () => {
  console.log("✅ Server is running on http://localhost:5000");
  initDb();
  cleanupOrphanedFiles();
});

// --- GEMINI MODEL ---
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });

// --- HTTP ROUTES ---
app.get("/", (req, res) => {
  res.render("index");
});

// --- AUTH ROUTES (UPDATED FOR USERNAME) ---

app.post("/register", async (req, res) => {
  try {
    const { username, password } = req.body; // Changed from email
    if (!username || !password) {
      return res.status(400).json({ message: "Username and password are required." });
    }

    const existingUser = await findUserByUsername(username); // Changed function
    if (existingUser) {
      return res.status(400).json({ message: "Username already in use." });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await createUser(username, passwordHash); // Changed argument

    // Create a token for the new user
    const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '1d' }); // Changed payload
    res.status(201).json({ message: "User created successfully", token });

  } catch (err) {
    console.error("Register error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

app.post("/login", async (req, res) => {
  try {
    const { username, password } = req.body; // Changed from email
    const user = await findUserByUsername(username); // Changed function

    if (!user) {
      return res.status(401).json({ message: "Invalid credentials." });
    }

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return res.status(401).json({ message: "Invalid credentials." });
    }

    // Create token
    const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '1d' }); // Changed payload
    res.json({ message: "Login successful", token });

  } catch (err) {
    console.error("Login error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

// Video serving route
app.get("/video/:filename", (req, res) => {
  const videoPath = path.join(VIDEO_DIR, req.params.filename);
  if (!fs.existsSync(videoPath)) {
    return res.status(404).send("Video not found");
  }
  const stat = fs.statSync(videoPath);
  const fileSize = stat.size;
  const range = req.headers.range;
  if (range) {
    const parts = range.replace(/bytes=/, "").split("-");
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
    const chunkSize = end - start + 1;
    const file = fs.createReadStream(videoPath, { start, end });
    const head = {
      "Content-Range": `bytes ${start}-${end}/${fileSize}`, "Accept-Ranges": "bytes", "Content-Length": chunkSize, "Content-Type": "video/mp4",
    };
    res.writeHead(206, head);
    file.pipe(res);
  } else {
    res.writeHead(200, { "Content-Length": fileSize, "Content-Type": "video/mp4" });
    fs.createReadStream(videoPath).pipe(res);
  }
});


// --- WEBSOCKET SERVER ---
const wss = new websocket.Server({ noServer: true });

// Handle WS Authentication on Upgrade
server.on('upgrade', (request, socket, head) => {
  const { query } = url.parse(request.url, true);
  const token = query.token;
  let userId = 'unknown';

  if (!token) {
    console.log("WS connection refused: No token.");
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    userId = decoded.id; 
    
    wss.handleUpgrade(request, socket, head, (ws) => {
      ws.userId = userId; 
      wss.emit('connection', ws, request);
    });
  } catch (err) {
    console.log("WS connection refused: Invalid token.");
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
  }
});

wss.on("connection", (client) => {
  console.log(`🔗 WebSocket client connected (User ID: ${client.userId})`);

  getHistory(client.userId)
    .then(history => {
      client.send(JSON.stringify({ type: "history", messages: history }));
    })
    .catch(err => console.error("Failed to send history:", err));

  client.on("message", async (msg) => {
    try {
      const message = JSON.parse(msg.toString());
      if (message.type === 'generate' && message.prompt) {
        console.log(`📝 User prompt (User ${client.userId}): ${message.prompt}`);
        await addMessage(client.userId, 'user', 'text', message.prompt);
        await handleGeneration(client, message.prompt, client.userId);
      }
    } catch (err) {
      console.error("❌ Message Error:", err);
      client.send(JSON.stringify({ type: "error", text: "Internal server error." }));
    }
  });

  client.on("close", () => {
    console.log(`❎ WebSocket client disconnected (User ID: ${client.userId})`);
  });
});

/**
 * Handles the entire video generation process.
 */
async function handleGeneration(client, userPrompt, userId) {
  const uniqueId = uuidv4();
  const scriptPath = path.join(TEMP_DIR, `script_${uniqueId}.py`);
  const outputVideo = `output_${uniqueId}.mp4`;
  const outputVideoPath = path.join(VIDEO_DIR, outputVideo);

  try {
    client.send(JSON.stringify({ type: "status", text: "Generating code..." }));

    const history = await getHistory(userId);
    const chatHistoryString = formatHistoryForGemini(history);
    
    const fullPrompt = `
You are "Prasanna's Manim Model".
Your only job is to write clean, working Python code using the Manim package to create animation videos.
Output only valid Python (.py) code, no explanations, no markdown fences.
Here is the recent chat history (for context):
${chatHistoryString}
User request:
${userPrompt}
`;

    const result = await model.generateContent(fullPrompt);
    const response = await result.response.text();
    const cleanCode = response.replace(/```[\s\S]*?```/g, "").trim();

    fs.writeFileSync(scriptPath, cleanCode);
    console.log("✅ Python code generated successfully.");

    client.send(JSON.stringify({ type: "status", text: "Preparing to render..." }));
    
    const dockerError = await runDockerProcess(scriptPath, outputVideo, client);

    if (dockerError) {
      console.warn("⚠️ Manim render failed. Trying fallback...");
      client.send(JSON.stringify({ type: "status", text: "Render failed, trying fallback..." }));
      const fallbackError = await runFallback(scriptPath, outputVideo, client);

      if (fallbackError) {
        console.error("❌❌ CRITICAL: Fallback render also failed.");
        const errorMsg = dockerError;
        await addMessage(userId, 'bot', 'error', errorMsg);
        client.send(JSON.stringify({ type: "error", text: errorMsg }));
      } else {
        console.log(`🎬 Fallback video generated: ${outputVideo}`);
        const videoUrl = `/video/${outputVideo}`;
        await addMessage(userId, 'bot', 'video', videoUrl);
        client.send(JSON.stringify({ type: "done", video: videoUrl }));
      }
    } else {
      console.log(`🎬 Video generated successfully: ${outputVideo}`);
      const videoUrl = `/video/${outputVideo}`;
      await addMessage(userId, 'bot', 'video', videoUrl);
      client.send(JSON.stringify({ type: "done", video: videoUrl }));
    }

  } catch (err) {
    console.error("❌ Generation Error:", err);
    await addMessage(userId, 'bot', 'error', err.message || "A critical server error occurred.");
    client.send(JSON.stringify({ type: "error", text: err.message || "A critical server error occurred." }));
  } finally {
    setTimeout(() => cleanupFiles(scriptPath, outputVideoPath), 10000);
  }
}

/**
 * Runs the main Docker Manim process.
 */
function runDockerProcess(scriptPath, outputVideo, client) {
  return new Promise((resolve) => {
    const dockerProcess = spawn("docker", [
      "run", "--rm", "-v", `${TEMP_DIR}:/app`, "-v", `${VIDEO_DIR}:/app/output`,
      "manim-box", "manim", path.basename(scriptPath), "-ql",
      "--media_dir", "/app/output", "--custom_folders", "True", "-o", outputVideo,
    ], { cwd: TEMP_DIR });

    let errorOutput = "";

    dockerProcess.stdout.on("data", (data) => {
      const text = data.toString();
      console.log(text);
      const match = text.match(/(\d+)%/);
      if (match) {
        client.send(JSON.stringify({ type: "progress", value: parseInt(match[1]) }));
      }
    });

    dockerProcess.stderr.on("data", (data) => {
      errorOutput += data.toString();
      console.error(data.toString());
    });

    dockerProcess.on("close", (code) => {
      const videoExists = fs.existsSync(path.join(VIDEO_DIR, outputVideo));
      if (code === 0 && videoExists) {
        resolve(null); // Success
      } else {
        resolve(errorOutput || "Docker process failed with no error output.");
      }
    });
  });
}

/**
 * Runs the fallback Manim process.
 */
function runFallback(scriptPath, outputVideo, client) {
  const fallbackScript = `
from manim import *
class Fallback(Scene):
    def construct(self):
        text = Text("Sorry, something went wrong.", color=RED).scale(0.8)
        self.play(Write(text))
        self.wait(2)
`;
  fs.writeFileSync(scriptPath, fallbackScript);
  console.log("📝 Wrote fallback script.");
  return runDockerProcess(scriptPath, outputVideo, client);
}

// --- HELPER FUNCTIONS ---
function formatHistoryForGemini(history, limit = 10) {
  return history.slice(-limit).map(msg => {
    if (msg.sender === 'user') return `User: ${msg.content}`;
    if (msg.message_type === 'video') return 'Bot: [Generated a video]';
    if (msg.message_type === 'text') return `Bot: ${msg.content}`;
    return '';
  }).filter(Boolean).join('\n');
}

function cleanupFiles(scriptPath, videoPath) {
  try {
    if (fs.existsSync(videoPath)) fs.unlinkSync(videoPath);
    if (fs.existsSync(scriptPath)) fs.unlinkSync(scriptPath);
  } catch (err) { console.error("⚠️ Cleanup error:", err); }
}

function cleanupOrphanedFiles() {
  console.log("🧹 Running startup file cleanup...");
  const now = Date.now();
  [TEMP_DIR, VIDEO_DIR].forEach(dir => {
    fs.readdir(dir, (err, files) => {
      if (err) return;
      files.forEach(file => {
        const filePath = path.join(dir, file);
        fs.stat(filePath, (err, stats) => {
          if (err) return;
          if (now - stats.mtimeMs > MAX_FILE_AGE_MS) {
            fs.unlink(filePath, err => {
              if (err) console.error(`Failed to delete old file ${filePath}:`, err);
              else console.log(`🧹 Deleted old file: ${filePath}`);
            });
          }
        });
      });
    });
  });
}