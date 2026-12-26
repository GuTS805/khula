import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { ALWAYS, Device, cleanCode, makeCodes, tipOf } from "./index.js";

test("the tip matches the contract's rule: half of a SHA-256", async () => {
  const code = "01".repeat(16);
  const expected = createHash("sha256").update(Buffer.from(code, "hex")).digest("hex").slice(0, 32);
  assert.equal(await tipOf(code), expected);
});

test("each code opens one lock, in order", async () => {
  const { tip, codes } = await makeCodes(3);
  const device = new Device(tip);
  for (const code of codes) {
    await device.sync({ locked: true, tip: device.tip });
    assert.equal(device.locked, true);
    assert.equal(await device.enter(code), true);
    assert.equal(device.locked, false);
  }
});

test("wrong, old and later codes stay out", async () => {
  const { tip, codes } = await makeCodes(3);
  const device = new Device(tip, { locked: true });
  for (const bad of ["", "zz", "00".repeat(16), tip, codes[1]]) {
    assert.equal(await device.enter(bad), false);
  }
  assert.equal(await device.enter(codes[0]), true);
  await device.sync({ locked: true, tip: device.tip });
  assert.equal(await device.enter(codes[0]), false, "a used code is dead");
});

test("a code can be typed with spaces, dashes and capitals", async () => {
  const { tip, codes } = await makeCodes(1);
  const typed = ` ${codes[0].toUpperCase().match(/.{4}/g).join("-")} `;
  assert.equal(cleanCode(typed), codes[0]);
  assert.equal(await new Device(tip, { locked: true }).enter(typed), true);
});

test("a published code opens the device through the contract", async () => {
  const { tip, codes } = await makeCodes(2);
  const device = new Device(tip, { locked: true });
  await device.sync({ locked: false, tip: codes[0] });
  assert.equal(device.locked, false);
  assert.equal(device.tip, codes[0]);
});

test("a device opened offline is not locked again by the old lock", async () => {
  const { tip, codes } = await makeCodes(2);
  const device = new Device(tip, { locked: true });
  await device.enter(codes[0]);
  await device.sync({ locked: true, tip });
  assert.equal(device.locked, false);
});

test("a device that was offline for several locks catches up", async () => {
  const { tip, codes } = await makeCodes(4);
  const device = new Device(tip, { locked: true });
  await device.sync({ locked: false, tip: codes[2] });
  assert.equal(device.locked, false);
  await device.sync({ locked: true, tip: codes[2] });
  assert.equal(await device.enter(codes[3]), true);
});

test("a lock meant for another device is ignored", async () => {
  const mine = await makeCodes(1);
  const other = await makeCodes(1);
  const device = new Device(mine.tip);
  await device.sync({ locked: true, tip: other.tip });
  assert.equal(device.locked, false);
});

test("a lock is limited first, and calls for help always work", async () => {
  const { tip, codes } = await makeCodes(1);
  const phone = new Device(tip);
  const allowed = () => ["games", "outgoing-calls", ...ALWAYS].filter((f) => phone.can(f));
  assert.equal(allowed().length, 5);
  await phone.sync({ locked: true, tip });
  assert.deepEqual(allowed(), ["outgoing-calls", ...ALWAYS]);
  await phone.sync({ locked: true, full: true, tip });
  assert.deepEqual(allowed(), ALWAYS);
  await phone.sync({ locked: true, full: false, tip });
  assert.equal(phone.can("outgoing-calls"), true, "paying eases the lock before the code comes");
  await phone.sync({ locked: true, full: true, tip });
  await phone.enter(codes[0]);
  assert.equal(phone.full, false);
  assert.equal(allowed().length, 5);
});
