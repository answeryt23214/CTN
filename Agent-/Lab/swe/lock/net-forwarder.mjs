// 只放行模型端点的转发器。跑在一个双网卡容器里：
//   - ctn-lock 内部网络（无外网）：agent 容器只有这张网卡
//   - 默认桥接网络（可出网）：只有本容器能出去
// agent 容器用 --add-host 把 api.deepseek.com 指到本容器的内部网络 IP。
// 本容器在 443 端口接 TLS 连接，解析 ClientHello 里的 SNI：
//   域名在放行名单里 → 原样转发字节流（TLS 直通，不解密，证书不受影响）
//   其他域名 / 非 TLS 流量 → 直接断开
import net from "node:net";
import tls from "node:tls";

const ALLOW = new Set((process.env.ALLOW_HOSTS || "api.deepseek.com").split(",").map((s) => s.trim()).filter(Boolean));
const PORT = Number(process.env.PORT || 443);

/** 从 TLS ClientHello 里取 SNI。数据不完整时返回 null（继续等）或 ""（解析失败）。 */
function sniOf(buf) {
  if (buf.length < 5) return null;
  if (buf[0] !== 0x16) return ""; // 不是 TLS handshake
  const recLen = buf.readUInt16BE(3);
  if (buf.length < 5 + recLen) return null;
  let p = 5;
  if (buf[p] !== 0x01) return ""; // 不是 ClientHello
  p += 4 + 2 + 32; // handshake header + version + random
  if (p >= buf.length) return "";
  const sidLen = buf[p]; p += 1 + sidLen;
  if (p + 2 > buf.length) return "";
  const csLen = buf.readUInt16BE(p); p += 2 + csLen;
  if (p + 1 > buf.length) return "";
  const compLen = buf[p]; p += 1 + compLen;
  if (p + 2 > buf.length) return "";
  const extTotal = buf.readUInt16BE(p); p += 2;
  const end = Math.min(p + extTotal, buf.length);
  while (p + 4 <= end) {
    const type = buf.readUInt16BE(p);
    const len = buf.readUInt16BE(p + 2);
    p += 4;
    if (type === 0x0000 && p + 5 <= end) {
      // server_name extension: list len(2) + type(1) + name len(2) + name
      const nameLen = buf.readUInt16BE(p + 3);
      if (p + 5 + nameLen <= end) return buf.toString("ascii", p + 5, p + 5 + nameLen);
      return "";
    }
    p += len;
  }
  return "";
}

const server = net.createServer((client) => {
  let head = Buffer.alloc(0);
  let decided = false;
  const onData = (chunk) => {
    if (decided) return;
    head = Buffer.concat([head, chunk]);
    const sni = sniOf(head);
    if (sni === null) {
      if (head.length > 16384) client.destroy();
      return;
    }
    decided = true;
    client.removeListener("data", onData);
    if (!ALLOW.has(sni)) {
      console.log(`DENY ${sni || "(no-sni)"} from ${client.remoteAddress}`);
      client.destroy();
      return;
    }
    const upstream = net.connect({ host: sni, port: 443 }, () => {
      upstream.write(head);
      client.pipe(upstream);
      upstream.pipe(client);
    });
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
    console.log(`ALLOW ${sni}`);
  };
  client.on("data", onData);
  client.on("error", () => {});
  setTimeout(() => { if (!decided) client.destroy(); }, 10000).unref();
});
server.listen(PORT, "0.0.0.0", () => console.log(`forwarder on :${PORT}, allow: ${[...ALLOW].join(",")}`));