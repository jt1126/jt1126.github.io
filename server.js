// server.js
// UDP receiver that reassembles JPEG frames, then broadcasts to browser over WebSocket.

const dgram = require("dgram");
const http = require("http");
const path = require("path");
const fs = require("fs");
const WebSocket = require("ws");

const SERVER_IP = "192.168.4.20";
const SERVER_PORT = 12345;

const CHUNK_SIZE = 1400;
const HEADER_SIZE = 24; // <qiiii = 8 + 4 + 4 + 4 + 4
const RECV_BUFFER_SIZE = CHUNK_SIZE + HEADER_SIZE;

const CTRL_PORT = 12345;            // Pi control receiver port
const ctrlSock = dgram.createSocket("udp4");
let ctrlSeq = 0;

let streamingEnabled = false;

// HTTP server to host the website
const publicDir = path.join(__dirname, "public");
const httpServer = http.createServer((req, res) => {
  const urlPath = req.url === "/" ? "/index.html" : req.url;
  const filePath = path.join(publicDir, urlPath);

  if (!filePath.startsWith(publicDir)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end("Not found");
    }
    const ext = path.extname(filePath).toLowerCase();
    const ct =
      ext === ".html"
        ? "text/html"
        : ext === ".js"
        ? "text/javascript"
        : ext === ".css"
        ? "text/css"
        : "application/octet-stream";
    res.writeHead(200, { "Content-Type": ct });
    res.end(data);
  });
});

function buildControlPacket({ frontWheel, backWheel, steering, checkpoint, dropped }) {
  // 4 + 4 + 8 + 2+2+2 + 1 + 4 + 1 = 28 bytes
  const buf = Buffer.alloc(28);
  let o = 0;

  buf.writeUInt32LE(0x434E5452, o); o += 4; // 'CNTR' magic 
  buf.writeUInt32LE(ctrlSeq++, o); o += 4;
  buf.writeBigUInt64LE(BigInt(Date.now()), o); o += 8; // timestamp ms

  buf.writeInt16LE(frontWheel, o); o += 2;
  buf.writeInt16LE(backWheel, o); o += 2;
  buf.writeInt16LE(steering, o); o += 2;

  buf.writeUInt8(checkpoint ? 1 : 0, o); o += 1;

  buf.writeUInt32LE((Number(dropped) >>> 0), o); o += 4;

  buf.writeUInt8(0, o); // padding / reserved

  return buf;
}

// WebSocket server for pushing frames to the page
const wss = new WebSocket.Server({ server: httpServer });
function broadcast(obj) {
  const msg = JSON.stringify(obj);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(msg);
  }
}
wss.on('connection', (ws) => {
  console.log('Browser connected');

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data);
      if (msg.command === 'START') {
        streamingEnabled = true;
        console.log('Streaming started');
        // Send a HELLO immediately to wake up the Pi
        sock.send(Buffer.from("HELLO"), SERVER_PORT, SERVER_IP, (err) => {
          if (err) console.error("HELLO send error:", err);
        });
      } else if (msg.command === 'STOP') {
        streamingEnabled = false;
        console.log('Streaming stopped');
        // Optionally clear any pending frame reassembly
        packets.clear();
        totalPackets = null;
        currentId = null;
      } else if (msg.type === "control") {
            console.log("Control received:", msg);
            if (!streamingEnabled) return;

            const droppedFrames = Math.max(0, framesAttempted - framesReceived);

            const pkt = buildControlPacket({
                frontWheel: msg.frontWheel,
                backWheel: msg.backWheel,
                steering: msg.steering,
                checkpoint: msg.checkpoint,
                dropped: droppedFrames,
            });

            ctrlSock.send(pkt, CTRL_PORT, SERVER_IP, (err) => {
                if (err) console.error("CTRL send error:", err);
            });    
        }
    } catch (e) {
      console.error('Invalid command from browser:', e);
    }
  });
});

httpServer.listen(3000, "0.0.0.0", () => {
  console.log("Web UI: http://localhost:3000");
});

//  UDP socket 
const sock = dgram.createSocket("udp4");
sock.on("error", (err) => {
  console.error("UDP error:", err);
  sock.close();
});

sock.bind(12345, "0.0.0.0", () => {
  // Increase buffer like Python set SO_RCVBUF
  try {
    sock.setRecvBufferSize(4 * 1024 * 1024);
  } catch {}
  const addr = sock.address();
  console.log(`Listening for JPEG packets on UDP port ${addr.port}...`);

  // Send HELLO to the Pi/server
  sock.send(Buffer.from("HELLO"), SERVER_PORT, SERVER_IP, (err) => {
    if (err) console.error("HELLO send error:", err);
  });
   sock.send(Buffer.from("HELLO"), SERVER_PORT, SERVER_IP, (err) => {
    if (err) console.error("HELLO send error:", err);
  });
});

//  Frame reassembly state (mirrors your Python logic) 
let packets = new Map(); // seq -> Buffer
let totalPackets = null; // int
let currentId = null; // frame_id
let lastFrameId = -1;

// Telemetry 
let framesAttempted = 0;          // total frames started (first packet seen)
let framesReceived = 0;           // frames successfully assembled
let lastDelay = 0;                // previous frame's delay (ms)
let jitter = 0;                   // absolute difference between consecutive delays

// FPS + delay stats (like your Python prints every 10 frames)
let frames = 0;
let startMs = Date.now();

function isJpeg(buf) {
  // JPEG SOI: FF D8, EOI: FF D9
  return (
    buf.length >= 4 &&
    buf[0] === 0xff &&
    buf[1] === 0xd8 &&
    buf[buf.length - 2] === 0xff &&
    buf[buf.length - 1] === 0xd9
  );
}

sock.on("message", (packet) => {
    

  if (packet.length < HEADER_SIZE) return;

  // Parse header FIRST
  const timestamp = packet.readBigInt64LE(0);
  const seq = packet.readInt32LE(8);
  const frameId = packet.readInt32LE(12);
  const total = packet.readInt32LE(16);
  const size = packet.readInt32LE(20);
  // Sanity checks
  if (size < 0 || total <= 0){
    console.log("Packet too small");
    return;
}
  if (packet.length < HEADER_SIZE + size) return;

  const data = packet.subarray(HEADER_SIZE, HEADER_SIZE + size);

  // Start of new frame
  if (currentId === null) {
    currentId = frameId;
    framesAttempted++;
  } else if (frameId !== currentId) {
    // drop partial if a newer frame starts
    if (frameId > currentId) {
        framesAttempted++;
        packets.clear();
        totalPackets = null;
        currentId = frameId;
    } else {
      return; // stale/old frame
    }
  }

  if (totalPackets === null) totalPackets = total;

  if (seq >= 0 && seq < totalPackets) {
    packets.set(seq, data);
  }

  if (totalPackets !== null && packets.size === totalPackets) {
    const parts = [];
    for (let i = 0; i < totalPackets; i++) {
      parts.push(packets.get(i) || Buffer.alloc(0));
    }
    const jpeg = Buffer.concat(parts);

    //console.log("Frame complete:", currentId, "jpegBytes:", jpeg.length);

    if (isJpeg(jpeg)) {
        framesReceived++;
        lastFrameId = currentId;
        const nowMs = Date.now();
        const ts = timestamp;

        const tsAsMs_ns = Number(ts / 1_000_000n);
        const tsAsMs_us = Number(ts / 1_000n);
        const tsAsMs_ms = Number(ts);

        function abs(x) { return Math.abs(x); }

        const d_ns = abs(nowMs - tsAsMs_ns);
        const d_us = abs(nowMs - tsAsMs_us);
        const d_ms = abs(nowMs - tsAsMs_ms);

        let sentMs = tsAsMs_ns;
        if (d_us < d_ns && d_us < d_ms) sentMs = tsAsMs_us;
        else if (d_ms < d_ns && d_ms < d_us) sentMs = tsAsMs_ms;

        const delayMs = nowMs - sentMs

        if (lastDelay !== 0) {
            jitter = Math.abs(delayMs - lastDelay);
        }
        lastDelay = delayMs;

        // Loss percentage (as a string with one decimal)
        const lossPercent = framesAttempted > 0
            ? ((framesAttempted - framesReceived) / framesAttempted * 100).toFixed(1)
            : "0.0";


        if (streamingEnabled){
            const b64 = jpeg.toString("base64");
            broadcast({
                type: "frame",
                frameId: lastFrameId,
                delayMs,
                jitter,                       
                loss: lossPercent,
                jpegB64: b64,
            });
        }
    }

    packets.clear();
    if(streamingEnabled){
        setTimeout(() => {
    sock.send(Buffer.from("HELLO"), SERVER_PORT, SERVER_IP, (err) => {
        if (err) console.error("HELLO send error:", err);
        });}, 20); // delay 20 ms
        
    }
    totalPackets = null;
    currentId = null;
  }
});
