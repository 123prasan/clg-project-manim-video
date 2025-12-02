from flask import Flask, render_template, request, jsonify
from google import genai
import os

# 1. Initialize Flask App and Gemini Client
app = Flask(__name__)

# The client automatically looks for the GEMINI_API_KEY environment variable!
try:
    client = genai.Client()
    print("Gemini client initialized successfully.")
except Exception as e:
    print(f"Error initializing Gemini client: {e}")
    # Set the client to None so the app still runs, but API calls will fail
    client = None

# --- FRONTEND ROUTES ---
@app.route('/')
def index():
    """Serves the main HTML page."""
    return render_template('index.html')

# --- API ROUTE FOR CHATBOT ---
@app.route('/generate', methods=['POST'])
def generate_content():
    if not client:
        return jsonify({"error": "API Key not set up correctly on the server."}), 500

    # 1. Get the prompt from the web page
    user_prompt = request.json.get('prompt')
    if not user_prompt:
        return jsonify({"error": "No prompt provided."}), 400

    print(f"Received prompt: {user_prompt}")
    
    # 2. **BASIC STEP:** Call the Gemini API for simple text response
    # We use gemini-2.5-flash here. (EASIER/FREE)
    # The Veo video model is a separate, more complex step.
    try:
        response = client.models.generate_content(
            model="gemini-2.5-flash", 
            contents=f"You are a helpful video prompt assistant. Refine the user's request for a better video generation model: '{user_prompt}'"
        )
        ai_response = response.text
    except Exception as e:
        ai_response = f"An API error occurred: {e}"
    print(ai_response)
    # 3. Send the result back to the web page
    return jsonify({"response": ai_response})

if __name__ == '__main__':
    # Flask will run on http://127.0.0.1:5000/
    app.run(debug=True)