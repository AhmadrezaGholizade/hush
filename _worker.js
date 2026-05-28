// ============================================
// پروکسی ساده روی Cloudflare Worker
// ============================================

// UUID خودت رو اینجا وارد کن (از سایت uuidgenerator.net بساز)
const USER_ID = '91be3201-b808-441e-ab47-fafe68771d34';

// لیست سرورهای واسطه (برای دور زدن محدودیت‌ها)
const PROXY_IPS = [
  'cdn.xn--b6gac.eu.org',
  'workers.cloudflare.cyou'
];

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    
    // ========================================
    // مسیر 1: صفحه اصلی برای دریافت کانفیگ
    // ========================================
    if (url.pathname === `/${USER_ID}`) {
      const workerUrl = request.headers.get('host');
      const vlessConfig = `vless://${USER_ID}@${workerUrl}:443?encryption=none&security=tls&sni=${workerUrl}&fp=chrome&type=ws&host=${workerUrl}&path=%2F%3Fed%3D2048#MyProxy`;
      
      return new Response(`
        <html>
          <head><title>پروکسی من - کانفیگ VLESS</title></head>
          <body style="font-family: Arial; padding: 20px; text-align: center;">
            <h1>✅ کانفیگ پروکسی شما</h1>
            <pre style="background: #f0f0f0; padding: 15px; border-radius: 8px; word-wrap: break-word;">${vlessConfig}</pre>
            <button onclick="navigator.clipboard.writeText('${vlessConfig}')">📋 کپی کن</button>
            <p style="margin-top: 20px;">این کانفیگ رو توی V2RayNG یا Nekobox وارد کن</p>
          </body>
        </html>
      `, {
        headers: { 'Content-Type': 'text/html;charset=utf-8' }
      });
    }
    
    // ========================================
    // مسیر 2: سابسکریپشن (برای کلاینت‌های خودکار)
    // ========================================
    if (url.pathname === `/sub/${USER_ID}`) {
      const workerUrl = request.headers.get('host');
      const configs = [];
      
      // تولید کانفیگ با پورت‌های مختلف
      const ports = [443, 8443, 2053, 2096];
      for (const port of ports) {
        configs.push(`vless://${USER_ID}@${workerUrl}:${port}?encryption=none&security=tls&sni=${workerUrl}&fp=chrome&type=ws&host=${workerUrl}&path=%2F%3Fed%3D2048#Proxy-${port}`);
      }
      
      return new Response(configs.join('\n'), {
        headers: { 'Content-Type': 'text/plain;charset=utf-8' }
      });
    }
    
    // ========================================
    // مسیر 3: مدیریت WebSocket (اتصال اصلی)
    // ========================================
    const upgradeHeader = request.headers.get('Upgrade');
    if (upgradeHeader === 'websocket') {
      return handleWebSocket(request, USER_ID);
    }
    
    // هر مسیر دیگه: خطای 404
    return new Response('❌ مسیر اشتباه است. از مسیر UUID استفاده کن.', { status: 404 });
  }
};

// ============================================
// مدیریت اتصال WebSocket (قلب پروکسی)
// ============================================
async function handleWebSocket(request, userId) {
  const webSocketPair = new WebSocketPair();
  const [client, server] = Object.values(webSocketPair);
  
  server.accept();
  
  // مدیریت پیام‌های دریافتی
  server.addEventListener('message', async event => {
    try {
      const data = event.data;
      
      // پردازش هدر VLESS (ساده شده)
      const processed = processVlessHeader(data, userId);
      
      if (processed.error) {
        server.send(new TextEncoder().encode('ERROR: ' + processed.error));
        return;
      }
      
      // اتصال به مقصد نهایی
      const socket = connect({
        hostname: processed.address,
        port: processed.port
      });
      
      // ارسال داده به مقصد
      const writer = socket.writable.getWriter();
      await writer.write(processed.data);
      writer.releaseLock();
      
      // دریافت پاسخ و ارسال به کلاینت
      const reader = socket.readable.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        server.send(value);
      }
      
    } catch (err) {
      console.log('Error:', err);
      server.send(new TextEncoder().encode('ERROR: ' + err.message));
    }
  });
  
  return new Response(null, {
    status: 101,
    webSocket: client
  });
}

// ============================================
// پردازش ساده هدر VLESS
// ============================================
function processVlessHeader(buffer, userId) {
  try {
    const data = new Uint8Array(buffer);
    
    // بررسی UUID (بایت 1 تا 16)
    const uuidBytes = data.slice(1, 17);
    const receivedUuid = arrayBufferToString(uuidBytes);
    
    if (receivedUuid !== userId) {
      return { error: 'UUID اشتباه است' };
    }
    
    // پیدا کردن آدرس و پورت
    let offset = 18 + data[17]; // رد شدن از آپشن‌ها
    
    const command = data[offset];
    if (command !== 1) { // 1 = TCP
      return { error: 'فقط پروتکل TCP پشتیبانی می‌شود' };
    }
    
    offset++;
    
    // خواندن پورت (2 بایت)
    const port = (data[offset] << 8) | data[offset + 1];
    offset += 2;
    
    // خواندن نوع آدرس
    const addrType = data[offset];
    offset++;
    
    let address = '';
    if (addrType === 1) { // IPv4
      address = `${data[offset]}.${data[offset+1]}.${data[offset+2]}.${data[offset+3]}`;
      offset += 4;
    } else if (addrType === 2) { // Domain
      const domainLen = data[offset];
      offset++;
      address = new TextDecoder().decode(data.slice(offset, offset + domainLen));
      offset += domainLen;
    }
    
    // داده باقی‌مانده
    const remainingData = data.slice(offset);
    
    return {
      address: address,
      port: port,
      data: remainingData,
      error: null
    };
    
  } catch (err) {
    return { error: err.message };
  }
}

// ============================================
// تبدیل ArrayBuffer به UUID string
// ============================================
function arrayBufferToString(buffer) {
  const hex = [];
  for (let i = 0; i < buffer.length; i++) {
    hex.push(buffer[i].toString(16).padStart(2, '0'));
  }
  return `${hex.slice(0,4).join('')}-${hex.slice(4,6).join('')}-${hex.slice(6,8).join('')}-${hex.slice(8,10).join('')}-${hex.slice(10,16).join('')}`;
}
