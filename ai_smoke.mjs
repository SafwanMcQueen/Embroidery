import sharp from "sharp";

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="240">
  <rect width="300" height="240" fill="#ffffff"/>
  <circle cx="150" cy="110" r="75" fill="#d92b2b"/>
  <rect x="80" y="195" width="140" height="30" fill="#1c1c1c"/>
</svg>`;
const png = await sharp(Buffer.from(svg)).png().toBuffer();

const { removeBackground, aiStatus } = await import("./src/ai.js");
console.log("status:", await aiStatus());
const t0 = Date.now();
const matte = await removeBackground(png);
console.log(`matte ${matte.width}x${matte.height} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
const at = (x, y) => matte.data[y * matte.width + x];
console.log("corner(5,5)=", at(5, 5), "circle(150,110)=", at(150, 110), "rect(150,210)=", at(150, 210), "gap(150,10)=", at(150, 10));
const bg = [at(5, 5), at(295, 5), at(5, 235), at(295, 235)];
const fg = [at(150, 110), at(150, 210)];
const ok = Math.max(...bg) < 80 && Math.min(...fg) > 180;
console.log(ok ? "AI-TEST PASS" : `AI-TEST FAIL bg=${bg} fg=${fg}`);
process.exit(ok ? 0 : 1);
