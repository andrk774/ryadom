import test from 'node:test';
import assert from 'node:assert/strict';
import { cutBackground } from '../public/editor-tools.js';

test('uniform border is removed without erasing enclosed matching details', () => {
  const data = new Uint8ClampedArray(5*5*4).fill(255);
  for (const i of [6,7,8,11,13,16,17,18]) data[i*4] = 0;
  let saved;
  cutBackground({getImageData:()=>({data}),putImageData:frame=>{saved=frame.data;}},5,5);
  assert.equal(saved[3],0);
  assert.equal(saved[6*4+3],255);
  assert.equal(saved[12*4+3],255);
  assert.throws(()=>cutBackground({getImageData:()=>({data:new Uint8ClampedArray(16).fill(255)})},2,2),/контрастный/);
});
