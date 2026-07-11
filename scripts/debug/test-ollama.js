
const http = require('http');

// 测试 1：健康检查 /api/tags
function testTags() {
  return new Promise((resolve, reject) => {
    const req = http.get('http://172.16.11.130:11434/api/tags', { timeout: 5000 }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        resolve({ status: res.statusCode, headers: res.headers, data });
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
  });
}

// 测试 2：实际调用 /v1/chat/completions
function testChatCompletions() {
  return new Promise((resolve, reject) => {
    const postData = JSON.stringify({
      model: 'deepseek-r1:14b',
      messages: [{ role: 'user', content: 'ping' }],
      max_tokens: 10,
      stream: false
    });
    
    const options = {
      hostname: '172.16.11.130',
      port: 11434,
      path: '/v1/chat/completions',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData)
      },
      timeout: 10000
    };
    
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        resolve({ status: res.statusCode, headers: res.headers, data });
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
    req.write(postData);
    req.end();
  });
}

console.log('Testing Ollama connection at 172.16.11.130:11434...\n');

testTags()
  .then(r => {
    console.log('✓ /api/tags success!');
    console.log('Status:', r.status);
    console.log('Response:', r.data.slice(0, 500));
    console.log('\n---\n');
    
    return testChatCompletions();
  })
  .then(r => {
    console.log('✓ /v1/chat/completions success!');
    console.log('Status:', r.status);
    console.log('Response:', r.data);
  })
  .catch(err => {
    console.error('✗ Error:', err.message);
    console.error(err.stack);
  });

