import { access, mkdir, rename } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";

const homeAssistantConfigRoot = process.env.HOME_ASSISTANT_CONFIG_ROOT?.trim()
  || path.join(os.homedir(), "docker", "homeassistant", "config");
const sourceRoot = path.join(homeAssistantConfigRoot, "www", "floorplan");
const destinationRoot = path.join(process.cwd(), "public", "floorplan");

const floors = [
  {
    id: "downstairs",
    base: "base.png",
    overlays: [
      "switch.yeelink_ylsw4_a0b6_switch.png",
      "light.yeelink_light3_4669_light.png",
      "switch.yeelink_ylsw4_7023_switch.png",
      "switch.yeelink_ylsw4_7503_switch.png",
    ],
  },
  {
    id: "upstairs",
    base: "base2.png",
    overlays: [
      "switch.yeelink_ylsw5_e52a_left_switch_service.png",
      "light.pmfbj_xsx341_74ea_light.png",
      "light.pmfbj_ts2001_5074_light.png",
      "switch.lumi_acn032_8a2f_left_switch_service.png",
    ],
  },
];

async function buildFloor({ id, base, overlays }) {
  const sourceFiles = [base, ...overlays].map((filename) => path.join(sourceRoot, filename));
  await Promise.all(sourceFiles.map((filename) => access(filename)));

  const output = path.join(destinationRoot, `${id}-all-lights.webp`);
  const temporaryOutput = path.join(destinationRoot, `.${id}-all-lights.tmp.webp`);
  await sharp(sourceFiles[0])
    .composite(sourceFiles.slice(1).map((input) => ({ input, blend: "lighten" })))
    .webp({ quality: 88, effort: 6, smartSubsample: true })
    .toFile(temporaryOutput);
  await rename(temporaryOutput, output);

  const metadata = await sharp(output).metadata();
  process.stdout.write(`${id}: ${metadata.width}x${metadata.height} -> ${output}\n`);
}

await mkdir(destinationRoot, { recursive: true });
for (const floor of floors) await buildFloor(floor);
