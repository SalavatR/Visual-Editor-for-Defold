import assert from 'node:assert/strict';
import { test } from 'node:test';
import { question, readAnswer } from '../src/host/discover';

const name = (s: string) => Buffer.concat([...s.split('.').flatMap(l => [Buffer.from([l.length]), Buffer.from(l)]), Buffer.from([0])]);
const record = (owner: Buffer, type: number, data: Buffer, ttl = 120) => Buffer.concat([owner, Buffer.from([0, type, 0x80, 1, 0, 0, 0, ttl, data.length >> 8, data.length & 255]), data]);
const packet = (...records: Buffer[]) => Buffer.concat([Buffer.from([0, 0, 0x84, 0, 0, 0, 0, records.length, 0, 0, 0, 0]), ...records]);
const texts = (...list: string[]) => Buffer.concat(list.flatMap(t => [Buffer.from([t.length]), Buffer.from(t)]));

const id = 'defold-1._defold._tcp.local';
const about = texts('name=Phone - 10.0.0.2 - Android', 'version=1.14.1', 'platform=arm64-android');
const srv = (port: number) => Buffer.concat([Buffer.from([0, 0, 0, 0, port >> 8, port & 255]), name('phone.local')]);

test('games that answer', () => {
  const game = { port: 8001, name: 'Phone - 10.0.0.2 - Android', version: '1.14.1', platform: 'arm64-android' };
  assert.deepEqual(readAnswer(packet(record(name(id), 16, about), record(name(id), 33, srv(8001)))), [game]);
  // The owner of the second record points to the name of the first one.
  assert.deepEqual(readAnswer(packet(record(name(id), 16, about), record(Buffer.from([192, 12]), 33, srv(8001)))), [game]);
});

test('other services, goodbyes, questions and broken packets are no games', () => {
  assert.deepEqual(readAnswer(packet(record(name('tv._airplay._tcp.local'), 33, srv(7000)))), []);
  assert.deepEqual(readAnswer(packet(record(name(id), 33, srv(8001), 0))), []);
  assert.deepEqual(readAnswer(question()), []);
  // A name that points to itself.
  assert.deepEqual(readAnswer(packet(record(Buffer.from([192, 12]), 33, srv(1)))), []);
  const whole = packet(record(name(id), 16, about), record(name(id), 33, srv(8001)));
  for (let n = 0; n < whole.length; n++) assert.ok(readAnswer(whole.subarray(0, n)).length <= 1);
});
