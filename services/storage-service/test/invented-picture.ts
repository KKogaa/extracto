import sharp from 'sharp';

const WIDTH = 1000;
const HEIGHT = 700;
const SHAPES = 14;

export function inventedPicture(seed: number): Promise<Buffer> {
  const next = numbersFrom(seed);
  const shapes = Array.from({ length: SHAPES }, () => {
    const [x, y, width, height] = [next(WIDTH), next(HEIGHT), 80 + next(400), 80 + next(300)];
    const colour = `rgb(${next(256)},${next(256)},${next(256)})`;
    return `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${colour}"/>`;
  });
  return drawn(`<rect width="100%" height="100%" fill="rgb(128,128,128)"/>${shapes.join('')}`);
}

export function placeholderPicture(): Promise<Buffer> {
  return drawn('<rect width="100%" height="100%" fill="#eee"/><circle cx="500" cy="350" r="40" fill="#ccc"/>');
}

export function watermarked(picture: Buffer): Promise<Buffer> {
  const mark = svg('<text x="300" y="370" font-size="70" fill="white" fill-opacity="0.5">inventado</text>');
  return sharp(picture).composite([{ input: mark }]).jpeg().toBuffer();
}

function drawn(shapes: string): Promise<Buffer> {
  return sharp(svg(shapes)).jpeg({ quality: 90 }).toBuffer();
}

function svg(content: string): Buffer {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">${content}</svg>`);
}

function numbersFrom(seed: number): (below: number) => number {
  let state = seed + 1;
  return (below) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}
