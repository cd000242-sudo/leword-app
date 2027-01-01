'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { tierOf, countFront, selectNicheFirst } = require('./today-picks-niche');
const { markUltra, attachRelated } = require('./today-picks-related');
const { archivedGoldenRows } = require('./today-picks-selection');
const near = { keyword: '밍크뮤수면조끼', searchVolume: 800, documentCount: 803, ratio: 1 };
const exact = { keyword: '수면조끼', searchVolume: 803, documentCount: 803, ratio: 1 };
const sss = (sv, dc, ratio) => sv >= 100 && sv <= 1500 && dc <= 500 && ratio >= 3;
test('실측 자료의 비율 0.996은 1.00으로 반올림되어 있어도 일반이다', () => {
  assert.equal(tierOf(near), 'plain');
  assert.equal(countFront([near, exact]), 1);
  const selected = selectNicheFirst([near,exact], new Map(), 2);
  assert.deepEqual(selected.map(row => row.keyword), [exact.keyword, near.keyword]);
  assert.equal(selected[1].ratio, 800 / 803);
  assert.equal(near.ratio, 1);
});
test('이전 회차의 잘못된 초황금 표시와 연관 황금도 원수치로 바로 잡는다', () => {
  const old = { ...near, searchVolume:1499, documentCount:500, ratio:3, ultra:true, related:[near, exact] };
  const [row] = markUltra([old], sss);
  assert.ok(!row.ultra);
  assert.equal(row.ratio, 1499 / 500);
  assert.deepEqual(row.related.map(r => r.keyword), [exact.keyword]);
  assert.equal(old.related.length, 2);
  assert.equal(attachRelated([exact],[near],{minRatio:1,isUltra:sss})[0].related, undefined);
});
test('보관한 후보와 문서 수 누락·0건은 반올림 수치만으로 황금으로 승격하지 않는다', () => {
  assert.equal(tierOf({...near, documentCount:0}), 'plain');
  const archive = [{builtAt:'2027-01-01T03:00:00Z', topics:[{topic:'경제',rows:[near,exact]}]}];
  assert.deepEqual(archivedGoldenRows(archive,'경제').map(row => row.keyword),[exact.keyword]);
});
