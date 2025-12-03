const express = require("express");
const websocket = require("ws");
const ejs = require("ejs");
const path = require("path");
const fs = require("fs");
const { spawn, spawnSync } = require("child_process");
const { v4: uuidv4 } = require("uuid");
const dotenv = require("dotenv");
const { model } = require("./geminiModel");
const http = require("http");
const { generateToken, verifyToken, extractTokenFromRequest } = require("./auth");
const { initRedis, checkRateLimit } = require("./rateLimit");

// --- DB IMPORTS (Simplified) ---
const { initDb, getHistory, addMessage } = require("./db.js");

dotenv.config();

// --- CONFIGURATION ---
const MAX_FILE_AGE_MS = 3600 * 1000; // 1 hour
const TEMP_DIR = path.join(__dirname, "temp");
const VIDEO_DIR = path.join(__dirname, "public/videos");
const LOG_DIR = path.join(__dirname, "logs");

// --- RENDER CONFIG (tunable via environment) ---
const DEFAULT_RENDER_QUALITY = (process.env.DEFAULT_RENDER_QUALITY || 'high').toLowerCase(); // low|medium|high|production
const ENABLE_GPU = (process.env.ENABLE_GPU === 'true');
const RENDER_TIMEOUT_MS = parseInt(process.env.RENDER_TIMEOUT_MS || `${1000 * 60 * 20}`, 10); // default 20 minutes for high-quality renders

// --- EXPRESS APP SETUP ---
const app = express();
app.set("view engine", "ejs");
app.use(express.static(path.join(__dirname, "public")));
app.set("views", path.join(__dirname, "views"));
app.use(express.json());

fs.mkdirSync(TEMP_DIR, { recursive: true });
fs.mkdirSync(VIDEO_DIR, { recursive: true });
fs.mkdirSync(LOG_DIR, { recursive: true });

// --- SERVER & DB STARTUP ---
const server = http.createServer(app);

server.listen(5000, async () => {
  console.log("✅ Server is running on http://localhost:5000");
  initDb();
  await initRedis(); // Initialize Redis for rate-limiting
  // cleanupOrphanedFiles();
});

// --- GEMINI MODEL ---
if (!model) {
  console.warn("⚠️ Gemini model not initialized. Set GEMINI_API_KEY in .env for AI generation.");
}

// --- HTTP ROUTES ---
app.get("/", (req, res) => {
  res.render("index");
});

// Generate a JWT token for a new chat session
app.post("/auth/token", (req, res) => {
  const chatId = uuidv4();
  const token = generateToken(chatId);
  res.json({ chatId, token });
});

// --- VIDEO SERVING ---
app.get("/video/:filename", (req, res) => {
  const videoPath = path.join(VIDEO_DIR, req.params.filename);
  if (!fs.existsSync(videoPath)) return res.status(404).send("Video not found");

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
      "Content-Range": `bytes ${start}-${end}/${fileSize}`,
      "Accept-Ranges": "bytes",
      "Content-Length": chunkSize,
      "Content-Type": "video/mp4",
    };
    res.writeHead(206, head);
    file.pipe(res);
  } else {
    res.writeHead(200, { "Content-Length": fileSize, "Content-Type": "video/mp4" });
    fs.createReadStream(videoPath).pipe(res);
  }
});

// --- WEBSOCKET SERVER ---
const wss = new websocket.Server({ server });

wss.on("connection", (client, req) => {
  // Accept WebSocket connection
  // Try to extract chatId from the JWT token passed in the WebSocket handshake
  try {
    const decoded = extractTokenFromRequest(req);
    if (decoded && decoded.chatId) {
      client.chat_id = decoded.chatId;
    } else {
      client.chat_id = uuidv4();
    }
  } catch (e) {
    client.chat_id = uuidv4();
  }
  client.ip = (req && req.socket && req.socket.remoteAddress) || "unknown";
  console.log(`🔗 WebSocket client connected (${client.chat_id}) from ${client.ip}`);
  // Monkey-patch client.send to log outgoing messages for debugging
  try {
    const _origSend = client.send.bind(client);
    client.send = function (data, ...args) {
      try {
        const preview = typeof data === 'string' ? data : JSON.stringify(data).slice(0,200);
        console.log(`🔸 WS send to ${client.chat_id}: ${preview}`);
      } catch (e) {
        console.log(`🔸 WS send to ${client.chat_id}: (unprintable)`);
      }
      return _origSend(data, ...args);
    };
  } catch (e) {
    // ignore
  }

  client.on("message", async (msg) => {
    // Log raw incoming messages for debugging
    try {
      console.log(`🔹 WS raw message from ${client.chat_id}: ${msg.toString().slice(0,200)}`);
    } catch (e) {
      console.log('🔹 WS raw message (unprintable)');
    }
    try {
      const message = JSON.parse(msg.toString());
      console.log(`▶️ WS parsed message for ${client.chat_id}: type=${message.type}` + (message.prompt ? ` prompt=${message.prompt.slice(0,120)}` : ""));

      if (!client.chat_id) {
        console.warn("WS ignored: client not authenticated.");
        return;
      }

      if (message.type === "get_history") {
        const history = await getHistory(client.chat_id);
        client.send(JSON.stringify({ type: "history", messages: history }));
        return;
      }

      if (message.type === "generate" && message.prompt) {
        // Check Redis-backed rate limit
        console.log(`🔎 Checking rate limit for ${client.ip}`);
        let allowed = true;
        try {
          // Protect against a hanging Redis call by racing with a timeout
          const timeoutMs = 2000;
          const race = await Promise.race([
            checkRateLimit(client.ip, 1),
            new Promise((res) => setTimeout(() => res('timeout'), timeoutMs)),
          ]);
          if (race === 'timeout') {
            console.warn(`⚠️ Rate limit check timed out after ${timeoutMs}ms for ${client.ip}, allowing request.`);
            allowed = true;
          } else {
            allowed = !!race;
          }
          console.log(`🔎 Rate limit result for ${client.ip}: ${allowed}`);
        } catch (err) {
          console.warn('⚠️ Rate limit check error, allowing request:', err && err.message);
          allowed = true;
        }
        if (!allowed) {
          client.send(JSON.stringify({ type: "error", text: "Rate limit: please wait before generating again." }));
          return;
        }

        console.log(`📝 User prompt (Chat ${client.chat_id}): ${message.prompt}`);
        await addMessage(client.chat_id, "user", "text", message.prompt);
        // Pass client-provided gen_id if present so frontend loader correlates
        const clientGenId = message.gen_id || null;
        const quality = message.quality || null; // allow frontend to request quality
        await handleGeneration(client, message.prompt, client.chat_id, client.ip, clientGenId, quality);
      }
    } catch (err) {
      console.error("❌ Message Error:", err);
      logServerError(`WebSocket message error from ${client.ip}: ${err.stack || err}`);
      client.send(JSON.stringify({ type: "error", text: "Internal server error." }));
    }
  });

  client.on("close", () => {
    console.log(`❎ WS client disconnected (${client.chat_id || "unknown"})`);
  });
});

// ------------------------------------------------------------------
// --- MAIN VIDEO GENERATION HANDLER ---
// ------------------------------------------------------------------
async function handleGeneration(client, userPrompt, chatId, clientIp, clientGenId = null, quality = null) {
  const uniqueId = uuidv4();
  const scriptPath = path.join(TEMP_DIR, `script_${uniqueId}.py`);
  const outputVideo = `output_${uniqueId}.mp4`;
  const outputVideoPath = path.join(VIDEO_DIR, outputVideo);

  try {
    // Determine genId: prefer client-provided id so frontend loader matches
    const genId = clientGenId || uniqueId;
    client.send(JSON.stringify({ type: "status", text: "Generating code...", gen_id: genId }));
    const history = await getHistory(chatId);
    const chatHistoryString = formatHistoryForGemini(history);

    // Strict, safety-focused prompt that constrains to minimal, guaranteed-safe Mobjects
    const fullPrompt = `
You are an expert Python developer. Your task: write ONLY valid Python code for Manim Community Edition v0.19.0.

CRITICAL RULES (must follow exactly):
1. Output ONLY code. NO explanations, markdown, or comments.
2. Start with: from manim import *
3. Define EXACTLY one class: class GeneratedScene(Scene) with a construct(self) method.
4. Use ONLY these safe Mobjects: Text, Square, Circle, Line, Dot, Rectangle, Arc.
5. Use ONLY these animations: Create, Write, FadeIn, FadeOut, Transform, Rotate, Scale, Move.
6. Use ONLY these constants: UP, DOWN, LEFT, RIGHT, ORIGIN, IN, OUT, WHITE, BLACK, RED, GREEN, BLUE.
7. Do NOT use: Cloud, AWS, Custom Objects, external files, os, sys, subprocess, file I/O.
8. Do NOT use MathTex/Tex or LaTeX — use Text() instead for all labels.
9. Keep construct() under 30 lines. Make simple, fast animations (no complex renders).
10. Scene must render in under 10 seconds.

WORKING EXAMPLE:
from manim import *
class GeneratedScene(Scene):
    def construct(self):
        circle = Circle(color=BLUE)
        square = Square(color=RED)
        self.play(Create(circle))
        self.wait(1)
        self.play(Transform(circle, square))
        self.wait(1)

Recent chat history:
${chatHistoryString}

User request:
${userPrompt}
`;

    const result = await model.generateContent(fullPrompt);
    const response = await result.response.text();
    let cleanCode = response.replace(/```[\s\S]*?```/g, "").trim();

    // --- SANITIZE CODE BEFORE EXECUTION ---
    cleanCode = sanitizePythonCode(cleanCode);

    fs.writeFileSync(scriptPath, cleanCode);
    console.log("✅ Python code generated successfully.");

    // --- VALIDATE GENERATED CODE USING CONTAINERIZED AST CHECKER ---
    try {
      client.send(JSON.stringify({ type: "status", text: "Validating code...", gen_id: genId }));
      const validate = spawnSync("docker", [
        "run",
        "--rm",
        "-v", `${TEMP_DIR}:/app`,
        "validator-box",
        `/app/${path.basename(scriptPath)}`
      ], { encoding: "utf8" });

      if (validate.status !== 0) {
        const out = (validate.stdout || "") + (validate.stderr || "");
        const shortOut = out.split("\n").slice(0,20).join("\n");
        console.warn(`🔻 Validator (docker) output (truncated):\n${shortOut}`);

        // If the validator image is missing or docker cannot pull it, fall back to local validator for dev
        const missingImage = /Unable to find image 'validator-box|pull access denied for validator-box|repository does not exist/.test(out);
        if (missingImage) {
          console.warn('⚠️ validator-box image missing; attempting local Python validator fallback (development only)');
          try {
            const validatorScript = path.join(__dirname, 'validate_python.py');
            // Try running with 'python' (works on Windows and Unix if python is on PATH)
            const localValidate = spawnSync('python', [validatorScript, scriptPath], { encoding: 'utf8' });
            const localOut = (localValidate.stdout || '') + (localValidate.stderr || '');
            const shortLocal = localOut.split('\n').slice(0,20).join('\n');
            console.log(`🔻 Local validator output (truncated):\n${shortLocal}`);
            if (localValidate.status === 0) {
              console.log('✅ Local validator passed; continuing to render (dev fallback).');
            } else {
                logServerError(`Validation failed for ${scriptPath} from ${clientIp}: ${shortLocal}`);
                const savedPath = path.join(LOG_DIR, `generated_${genId}.py`);
                try { fs.writeFileSync(savedPath, cleanCode, 'utf8'); } catch (e) { console.warn('Could not save generated code to logs:', e && e.message); }
                await addMessage(chatId, 'bot', 'error', 'Validation failed for generated code.');
                client.send(JSON.stringify({ type: 'error', text: `Validation failed: Code does not meet safety requirements. Saved generated code to ${savedPath}`, gen_id: genId }));
              return;
            }
          } catch (lvErr) {
            logServerError(`Local validator error for ${scriptPath}: ${lvErr.stack || lvErr}`);
            await addMessage(chatId, 'bot', 'error', 'Validation service unavailable.');
            client.send(JSON.stringify({ type: 'error', text: 'Validation service unavailable.', gen_id: genId }));
            return;
          }
        } else {
          const errMsg = out.split("\n").slice(0,10).join("\n");
          logServerError(`Validation failed for ${scriptPath} from ${clientIp}: ${errMsg}`);
          const savedPath = path.join(LOG_DIR, `generated_${genId}.py`);
          try { fs.writeFileSync(savedPath, cleanCode, 'utf8'); } catch (e) { console.warn('Could not save generated code to logs:', e && e.message); }
          await addMessage(chatId, "bot", "error", "Validation failed for generated code.");
          client.send(JSON.stringify({ type: "error", text: `Validation failed: Code does not meet safety requirements. Saved generated code to ${savedPath}`, gen_id: genId }));
          return;
        }
      }
    } catch (vErr) {
      logServerError(`Validator error for ${scriptPath}: ${vErr.stack || vErr}`);
      client.send(JSON.stringify({ type: "error", text: "Validation service unavailable.", gen_id: genId }));
      return;
    }

    client.send(JSON.stringify({ type: "status", text: "Preparing to render...", gen_id: genId }));

    // Determine render quality: prefer request quality, otherwise default
    const requestedQuality = quality || DEFAULT_RENDER_QUALITY;
    // Attempt render with an LLM-based repair loop (up to 3 attempts)
    let dockerError = await runDockerProcess(scriptPath, outputVideo, client, requestedQuality);
    let llmAttempts = 0;
    const maxLLMAttempts = 3;

    while (dockerError && llmAttempts < maxLLMAttempts) {
      llmAttempts++;
      console.warn(`⚠️ Render failed; LLM repair attempt ${llmAttempts} starting...`);

      // Analyze the error to gather a concise traceback
      const errorAnalysis = detectRuntimeErrors(dockerError);
      const tracebackText = errorAnalysis.fullError || dockerError;
      console.log(`🔍 LLM repair attempt ${llmAttempts} - detected ${errorAnalysis.detected.length} issue(s)`);

      if (!model) {
        console.warn('⚠️ No LLM model available; aborting LLM repair attempts.');
        break;
      }

      try {
        client.send(JSON.stringify({ type: "status", text: `Attempt ${llmAttempts}: asking model to patch code...`, gen_id: genId }));
        const patched = await llmRepairCode(cleanCode, tracebackText, userPrompt, genId);
        if (!patched || patched.trim().length === 0) {
          console.warn('⚠️ LLM returned empty patch; aborting LLM repairs.');
          break;
        }

        // Sanitize and write patched code
        cleanCode = sanitizePythonCode(patched);
        fs.writeFileSync(scriptPath, cleanCode);

            client.send(JSON.stringify({ type: "status", text: `Attempt ${llmAttempts}: patched code received, re-rendering...`, gen_id: genId }));
            dockerError = await runDockerProcess(scriptPath, outputVideo, client, requestedQuality);
      } catch (llmErr) {
        console.error('❌ LLM repair error:', llmErr);
        logServerError(`LLM repair error for ${scriptPath}: ${llmErr.stack || llmErr}`);
        break;
      }
    }

    if (dockerError) {
      console.warn("⚠️ Manim render failed after retries. Trying fallback...",dockerError);
      client.send(JSON.stringify({ type: "status", text: "Render failed, trying fallback...", gen_id: genId }));
      const fallbackError = await runFallback(scriptPath, outputVideo, client);

      if (fallbackError) {
        console.error("❌ Fallback render failed.");
        await addMessage(chatId, "bot", "error", dockerError);
        client.send(JSON.stringify({ type: "error", text: dockerError, gen_id: genId }));
      } else {
        console.log(`🎬 Fallback video generated: ${outputVideo}`);
        const videoUrl = `/video/${outputVideo}`;
        await addMessage(chatId, "bot", "video", videoUrl);
        client.send(JSON.stringify({ type: "done", video: videoUrl, gen_id: genId }));
      }
    } else {
      console.log(`🎬 Video generated successfully: ${outputVideo}`);
      const videoUrl = `/video/${outputVideo}`;
      await addMessage(chatId, "bot", "video", videoUrl);
      client.send(JSON.stringify({ type: "done", video: videoUrl, gen_id: genId }));
    }
  } catch (err) {
    console.error("❌ Generation Error:", err);
    await addMessage(chatId, "bot", "error", err.message || "A critical server error occurred.");
    client.send(JSON.stringify({ type: "error", text: err.message || "A critical server error occurred.", gen_id: genId }));
  } finally {
    setTimeout(() => cleanupFiles(scriptPath, outputVideoPath), 10000);
  }
}

// ------------------------------------------------------------------
// --- HELPER FUNCTIONS ---
// ------------------------------------------------------------------
function sanitizePythonCode(code) {
  // Ensure import
  if (!/from\s+manim\s+import\s+\*/.test(code))
    code = `from manim import *\nfrom math import pi\n\n` + code;

  // Replace bad constants
  code = code.replace(/\bABOUT_[XYZ]\b/g, "OUT");

  // Fix missing Scene class
  if (!/class\s+\w+\(Scene\)/.test(code)) {
    const indented = code
      .split("\n")
      .map((l) => "        " + l)
      .join("\n");
    // Wrap user content in try/except to ensure rendering falls back on runtime errors
    const tryWrapped = `        try:\n${indented}\n        except Exception as e:\n            print(\"Construct error:\", e)\n            # Fallback: show a simple text informing about the error\n            self.play(Write(Text(\"Rendering fallback due to error\")))\n            self.wait(1)\n`;
    code = `from manim import *\n\nclass GeneratedScene(Scene):\n    def construct(self):\n${tryWrapped}\n`;
  }

  // Rename any Scene subclass to GeneratedScene
  code = code.replace(/class\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(Scene\)/, "class GeneratedScene(Scene)");

  // Add safe_math helper if MathTex found
  if (/\bMathTex\b/.test(code) && !/def\s+safe_math\(/.test(code)) {
    const helper = `
def safe_math(s):
    try:
        return MathTex(s)
    except Exception:
        return Text(s)
`;
    code = code.replace(/(from\s+manim\s+import\s+\*[\s\S]*?\n)/, `$1${helper}`);
    code = code.replace(/\bMathTex\s*\(/g, "safe_math(");
  }

  return code.trim() + "\n";
}

/**
 * Detect common runtime errors in generated code (NameError, AttributeError, etc.)
 * @param {string} errorText - stderr or error message from manim render
 * @returns {Object} - {detected: string[], severity: 'low'|'medium'|'high', fullError: string}
 */
function detectRuntimeErrors(errorText) {
  const detected = [];
  let fullError = errorText.split('\n').slice(0, 10).join('\n'); // first 10 lines
  
  if (/NameError: name '([^']+)' is not defined/.test(errorText)) {
    const match = errorText.match(/NameError: name '([^']+)' is not defined/);
    detected.push(`NameError: undefined '${match[1]}'`);
  }
  if (/AttributeError: [^\n]+has no attribute/.test(errorText)) {
    detected.push("AttributeError: invalid object method/property");
  }
  if (/ImportError|ModuleNotFoundError/.test(errorText)) {
    detected.push("ImportError: missing module");
  }
  if (/TypeError: [^\n]+argument/.test(errorText)) {
    detected.push("TypeError: wrong function arguments");
  }
  if (/ValueError: [^\n]+/.test(errorText)) {
    detected.push("ValueError: invalid value");
  }
  if (/SyntaxError/.test(errorText)) {
    detected.push("SyntaxError: invalid Python syntax");
  }
  
  // If no specific error detected but errorText is non-empty, it's likely a generic render failure
  if (detected.length === 0 && errorText && errorText.trim().length > 0) {
    // Check for common patterns even if not explicitly matched
    if (/error|failed|traceback/i.test(errorText)) {
      detected.push("Generic render error (see logs)");
    }
  }
  
  const severity = detected.length > 2 ? 'high' : detected.length > 0 ? 'medium' : 'low';
  return { detected, severity, fullError };
}

/**
 * Attempt to auto-fix common code issues
 * @param {string} code - generated code
 * @param {string[]} errors - detected error types
 * @returns {string} - fixed code
 */
function autoFixCode(code, errors) {
  let fixed = code;
  
  // Fix: remove references to undefined Mobjects like Cloud, AWS, etc.
  const undefinedMobjects = /NameError: undefined '(Cloud|AWS|FocusOn|SVGMobject|ImageMobject)'/;
  if (errors.some(e => undefinedMobjects.test(e))) {
    console.log("🔧 Auto-fix: removing undefined Mobjects");
    fixed = fixed.replace(/\bCloud\s*\(/g, "Circle(");
    fixed = fixed.replace(/\bAWS\s*\(/g, "Square(");
    fixed = fixed.replace(/\bFocusOn\s*\([^)]*\)/g, "Write(Text(''))");
  }
  
  // Fix: replace MathTex with Text for LaTeX errors
  if (/MathTex|LaTeX|TeX/.test(errors.join(""))) {
    console.log("🔧 Auto-fix: replacing MathTex/Tex with Text");
    fixed = fixed.replace(/\bMathTex\s*\(/g, "Text(");
    fixed = fixed.replace(/\bTex\s*\(/g, "Text(");
  }
  
  // Fix: add missing scene.add() if objects aren't being played
  if (/AttributeError.*has no attribute.*add/.test(errors.join(""))) {
    console.log("🔧 Auto-fix: wrapping objects in self.add()");
    // Simple heuristic: wrap variable declarations followed by no animation
    fixed = fixed.replace(/^\s*([\w_]+)\s*=\s*(Circle|Square|Line|Text|Dot|Rectangle|Arc)\([^)]*\)\s*$/gm, 
      "self.add($1)\n$1 = $2($&)");
  }
  
  // Fix: ensure no undefined color constants
  fixed = fixed.replace(/color\s*=\s*([A-Z_]+)/g, (match, colorName) => {
    const validColors = ['WHITE', 'BLACK', 'RED', 'GREEN', 'BLUE', 'YELLOW', 'PINK', 'GREY', 'GRAY'];
    if (!validColors.includes(colorName)) {
      console.log(`🔧 Auto-fix: replacing undefined color ${colorName} with BLUE`);
      return 'color=BLUE';
    }
    return match;
  });
  
  return fixed;
}

/**
 * Ask the LLM to patch the generated Manim Python code given a traceback.
 * Returns the patched file contents as a string (or throws on error).
 */
async function llmRepairCode(code, traceback, userPrompt, genId = null) {
  if (!model) throw new Error('LLM model not initialized');

  // Build a constrained repair prompt for the LLM
  const repairPrompt = `You are an expert Python developer. You will be given:
1) A user's original natural-language prompt that requested a Manim scene.
2) A Python file that targets Manim Community Edition v0.19.0 which may have runtime errors.
3) The traceback from attempting to render that file.

Your task: produce a patched, valid Python file that renders with Manim v0.19.0.
Constraints (must follow exactly):
- Output ONLY the full file contents, with no explanation or markdown fences.
- The file must start with: from manim import *\n
- Define EXACTLY one class named GeneratedScene(Scene) with a construct(self) method.
- Do NOT use file I/O, networking, or external imports (no os, sys, subprocess, open).
- Replace MathTex/Tex/ImageMobject with Text where necessary.
- Keep the scene simple and short (construct() under ~30 lines) to ensure quick rendering.

User prompt:
${userPrompt}

Traceback (first lines):
${traceback}

Original file:
${code}

Patched file (output only the new file contents):`;

  const result = await model.generateContent(repairPrompt);
  const responseText = await result.response.text();
  let patched = responseText.replace(/```[\s\S]*?```/g, "").trim();
  return patched;
}

function runDockerProcess(scriptPath, outputVideo, client, quality = 'high') {
  return new Promise((resolve) => {
    // Map quality to manim short flags and resolution
    const q = (quality || 'high').toLowerCase();
    const qualityMap = { low: 'ql', medium: 'qm', high: 'qh', production: 'p' };
    const resMap = { low: '640,360', medium: '1280,720', high: '1920,1080', production: '3840,2160' };
    const memCpuMap = {
      low: { mem: '1g', cpus: '1.0' },
      medium: { mem: '2g', cpus: '1.5' },
      high: { mem: '4g', cpus: '2.0' },
      production: { mem: '8g', cpus: '4.0' }
    };

    const manimQualityFlag = qualityMap[q] || qualityMap['high'];
    const resolution = resMap[q] || resMap['high'];
    const resources = memCpuMap[q] || memCpuMap['high'];

    const dockerArgs = ["run", "--rm"];
    // Add GPU flags if enabled
    if (ENABLE_GPU) {
      dockerArgs.push('--gpus', 'all');
    }
    dockerArgs.push(
      '--memory', resources.mem,
      '--cpus', resources.cpus,
      '--pids-limit', '512',
      '--network', 'none',
      '--security-opt', 'no-new-privileges',
      '-v', `${TEMP_DIR}:/app`,
      '-v', `${VIDEO_DIR}:/app/output`
    );

    // Choose image based on GPU availability
    const image = ENABLE_GPU ? 'manim-box-gpu' : 'manim-box';
    dockerArgs.push(image, 'manim', path.basename(scriptPath), `-${manimQualityFlag}`);

    // Add resolution and media dir
    dockerArgs.push('--media_dir', '/app/output', '--custom_folders', 'True', '-r', resolution, '-o', outputVideo);

    const dockerProcess = spawn('docker', dockerArgs, { cwd: TEMP_DIR });

    let errorOutput = '';
    let finished = false;

    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        try { dockerProcess.kill('SIGKILL'); } catch (e) { /* ignore */ }
        console.error(`⚠️ Docker render timed out for ${scriptPath}`);
        resolve('Render timed out. The job took too long.');
      }
    }, RENDER_TIMEOUT_MS);

    dockerProcess.stdout.on('data', (data) => {
      const text = data.toString();
      const match = text.match(/(\d+)%/);
      if (match) client.send(JSON.stringify({ type: 'progress', value: parseInt(match[1]) }));
    });

    dockerProcess.stderr.on('data', (data) => { errorOutput += data.toString(); });

    dockerProcess.on('close', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      const videoExists = fs.existsSync(path.join(VIDEO_DIR, outputVideo));
      if (code === 0 && videoExists) return resolve(null);
      const errText = `Docker render failed (code=${code}) for ${scriptPath} from ${client && client.ip}:\n${errorOutput}`;
      logServerError(errText);
      return resolve('Render failed. See server logs for details.');
    });
  });
}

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
  return runDockerProcess(scriptPath, outputVideo, client, 'low');
}

function formatHistoryForGemini(history, limit = 10) {
  return history
    .slice(-limit)
    .map((msg) => {
      if (msg.sender === "user") return `User: ${msg.content}`;
      if (msg.message_type === "video") return "Bot: [Generated a video]";
      if (msg.message_type === "text") return `Bot: ${msg.content}`;
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function cleanupFiles(scriptPath, videoPath) {
  try {
    if (fs.existsSync(videoPath)) fs.unlinkSync(videoPath);
    if (fs.existsSync(scriptPath)) fs.unlinkSync(scriptPath);
  } catch (err) {
    console.error("⚠️ Cleanup error:", err);
  }
}

function cleanupOrphanedFiles() {
  console.log("🧹 Running startup file cleanup...");
  const now = Date.now();
  [TEMP_DIR, VIDEO_DIR].forEach((dir) => {
    fs.readdir(dir, (err, files) => {
      if (err) return;
      files.forEach((file) => {
        const filePath = path.join(dir, file);
        fs.stat(filePath, (err, stats) => {
          if (err) return;
          if (now - stats.mtimeMs > MAX_FILE_AGE_MS) {
            fs.unlink(filePath, (err) => {
              if (err) console.error(`Failed to delete old file ${filePath}:`, err);
              else console.log(`🧹 Deleted old file: ${filePath}`);
            });
          }
        });
      });
    });
  });
}

function logServerError(text) {
  try {
    const ts = new Date().toISOString();
    const file = path.join(LOG_DIR, `errors.log`);
    fs.appendFileSync(file, `[${ts}] ${text.replace(/\r?\n/g, "\\n")}\\n\\n`);
  } catch (err) {
    console.error("Failed to write server log:", err);
  }
}
