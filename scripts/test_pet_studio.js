'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const petStudioMod = require('../lib/pet-studio');
const patrickIdle = require('../lib/patrick-idle');

// Tiny valid 1x1 PNG
const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

function testPetStudioCrudAndExport() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-petstudio-'));
  try {
    const fakePatrick = path.join(dir, 'patrick.png');
    fs.writeFileSync(fakePatrick, Buffer.from(TINY_PNG_B64, 'base64'));
    const studio = petStudioMod.createPetStudio(dir, {
      sheet: fakePatrick,
      sheetFlip: fakePatrick,
      masks: '',
    });

    assert.strictEqual(studio.listPacks().length, 1);
    assert.strictEqual(studio.listPacks()[0].id, 'patrick');

    // Import custom 1x1 avatar
    const imported = studio.importPack({
      name: '像素小猫',
      cols: 1,
      rows: 1,
      sheetBase64: `data:image/png;base64,${TINY_PNG_B64}`,
      actionCombos: { onTap: { frames: ['happy0', 'idle0'], intervalMs: 120, effect: 'sparkle' } },
      sadLines: ['喵呜，快来背词！'],
    });
    assert.strictEqual(imported.pack.name, '像素小猫');
    assert.strictEqual(imported.pack.cell.w, 16);
    assert.strictEqual(imported.pack.cell.h, 16);
    assert.strictEqual(imported.studioState.activePackId, imported.pack.id);
    assert.strictEqual(imported.studioState.actionCombos.onTap.effect, 'sparkle');
    assert.deepStrictEqual(imported.studioState.sadLines, ['喵呜，快来背词！']);
    assert.strictEqual(studio.listPacks().length, 2);

    // Export pack JSON
    const exported = studio.exportPackJson(imported.pack.id);
    assert.strictEqual(exported.format, 'wordpaper-pet-pack-v1');
    assert.ok(exported.sheetBase64.startsWith('data:image/png;base64,'));

    // Built-in Patrick cannot be deleted
    assert.strictEqual(studio.deletePack('patrick'), false);
    // Custom pack can be deleted & resets activePackId to patrick
    assert.strictEqual(studio.deletePack(imported.pack.id), true);
    assert.strictEqual(studio.loadStudioState().activePackId, 'patrick');
    assert.strictEqual(studio.listPacks().length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function testCustomIdleThresholds() {
  const clock = patrickIdle.createIdleClock({}, { sadMs: 120000, angryMs: 240000 });
  clock.context({ userKey: 'u1', studyAt: 1, eligible: true });
  let t = 1000;
  clock.tick(t, false);
  for (let i = 0; i < 65; i++) { t += 2000; clock.tick(t, false); } // 130s
  assert.strictEqual(clock.snapshot().phase, 1, 'should enter sad phase after custom 2 min');
  for (let i = 0; i < 60; i++) { t += 2000; clock.tick(t, false); } // 250s
  assert.strictEqual(clock.snapshot().phase, 2, 'should enter angry phase after custom 4 min');
}

testPetStudioCrudAndExport();
testCustomIdleThresholds();
console.log('✓ test_pet_studio passed');
