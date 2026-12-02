const test = require('node:test');
const assert = require('node:assert/strict');
const { releaseVersion } = require('../build/release-version');

test('a tag above the latest Release becomes the app version', () => {
  assert.equal(releaseVersion('v0.0.26', 'v0.0.25'), '0.0.26');
  assert.equal(releaseVersion('v0.1.0', 'v0.0.25'), '0.1.0');
  assert.equal(releaseVersion('v1.0.0', 'v0.9.99'), '1.0.0');
});

test('the first Release needs no earlier one', () => {
  assert.equal(releaseVersion('v0.0.1', ''), '0.0.1');
});

test('a tag equal to or below the latest Release is refused, so the updater always sees a newer version', () => {
  assert.throws(() => releaseVersion('v0.0.25', 'v0.0.25'), /not higher/);
  assert.throws(() => releaseVersion('v0.0.24', 'v0.0.25'), /not higher/);
  assert.throws(() => releaseVersion('v0.0.9', 'v0.0.10'), /not higher/);
});

test('a tag that is not plain vX.Y.Z is refused', () => {
  for (const tag of ['0.0.26', 'v0.0', 'v0.0.26-beta.1', 'v01.0.0', 'engine-v0.8.8', '']) {
    assert.throws(() => releaseVersion(tag, 'v0.0.25'), /not a vX\.Y\.Z tag/);
  }
});
