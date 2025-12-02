#!/usr/bin/env node
// Simple test script to verify API endpoints

const http = require('http');

function makeRequest(path, method = 'GET') {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: 'localhost',
      port: 5000,
      path: path,
      method: method,
      headers: { 'Content-Type': 'application/json' }
    };

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        resolve({ status: res.statusCode, data: data });
      });
    });

    req.on('error', reject);
    req.end();
  });
}

async function runTests() {
  console.log('Testing API endpoints...\n');

  try {
    // Test /auth/token
    console.log('Testing POST /auth/token...');
    const authRes = await makeRequest('/auth/token', 'POST');
    console.log(`Status: ${authRes.status}`);
    console.log(`Response: ${authRes.data}\n`);

    if (authRes.status === 200) {
      const tokenData = JSON.parse(authRes.data);
      console.log(`✅ Auth token generated: ${tokenData.token.substring(0, 20)}...\n`);
    }

    // Test / (home)
    console.log('Testing GET /...');
    const homeRes = await makeRequest('/');
    console.log(`Status: ${homeRes.status}`);
    console.log(`Response length: ${homeRes.data.length} bytes\n`);

    if (homeRes.status === 200) {
      console.log('✅ Home page loads successfully\n');
    }
  } catch (err) {
    console.error('❌ Error testing API:', err.message);
  }

  process.exit(0);
}

// Wait a moment for server to be ready, then run tests
setTimeout(runTests, 2000);
