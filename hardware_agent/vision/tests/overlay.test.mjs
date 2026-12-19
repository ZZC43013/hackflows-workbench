import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bboxToPixels,
  clampBbox,
  containRect,
  pointInRect,
  severityColor,
  severityLabel,
} from '../static/vision-geometry.mjs';

test('containRect letterboxes a 4:3 camera inside a 16:9 stage', () => {
  const rect = containRect(1600, 900, 640, 480);
  assert.equal(rect.width, 1200);
  assert.equal(rect.height, 900);
  assert.equal(rect.x, 200);
  assert.equal(rect.y, 0);
});

test('containRect letterboxes a 16:9 video inside a 4:3 stage', () => {
  const rect = containRect(800, 600, 1280, 720);
  assert.equal(rect.width, 800);
  assert.equal(rect.height, 450);
  assert.equal(rect.x, 0);
  assert.equal(rect.y, 75);
});

test('containRect handles missing dimensions safely', () => {
  assert.deepEqual(containRect(0, 100, 640, 480), { x: 0, y: 0, width: 0, height: 0 });
  assert.deepEqual(containRect(800, 600, 0, 0), { x: 0, y: 0, width: 800, height: 600 });
});

test('clampBbox clips to 0..1000 and rejects invalid input', () => {
  assert.deepEqual(clampBbox({ x: -50, y: 900, width: 200, height: 300 }), {
    x: 0,
    y: 900,
    width: 150,
    height: 100,
  });
  assert.equal(clampBbox([10, 20, 30, 40]), null);
  assert.equal(clampBbox({ x: 10, y: 20, width: 0, height: 10 }), null);
  assert.equal(clampBbox({ x: 10, y: 20, width: NaN, height: 10 }), null);
  assert.equal(clampBbox(null), null);
});

test('bboxToPixels is relative to the fitted video content rect', () => {
  const rect = { x: 200, y: 0, width: 1200, height: 900 };
  assert.deepEqual(bboxToPixels({ x: 500, y: 500, width: 500, height: 500 }, rect), {
    x: 800,
    y: 450,
    width: 600,
    height: 450,
  });
  assert.equal(bboxToPixels({ x: 0, y: 0, width: 0, height: 10 }, rect), null);
});

test('pointInRect and severity helpers', () => {
  const rect = { x: 10, y: 20, width: 100, height: 50 };
  assert.equal(pointInRect(10, 20, rect), true);
  assert.equal(pointInRect(110, 70, rect), true);
  assert.equal(pointInRect(111, 70, rect), false);
  assert.equal(severityColor('high'), '#ff5d5d');
  assert.equal(severityColor('unknown'), '#56b6ff');
  assert.equal(severityLabel('medium'), '中');
});
