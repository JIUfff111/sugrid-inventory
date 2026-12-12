import assert from 'node:assert/strict';
import test from 'node:test';
import { filterPurchaseMachines, purchaseMachineFocusTerm } from '../src/lib/purchase-order-view.ts';

const machines = [
  { id: 'one', sn: 'SN-A102', itemNumber: 'EQ-009', brand: 'Lenovo', model: 'ThinkPad X1', productType: '笔记本', cpu: 'i7', ram: '16GB', storage: '512GB', gpu: null, screen: '14 inch' },
  { id: 'two', sn: 'SN-B210', itemNumber: 'EQ-010', brand: 'Dell', model: 'Latitude 7440', productType: '笔记本', cpu: 'i5', ram: '16GB', storage: '256GB', gpu: null, screen: '14 inch' },
  { id: 'three', sn: 'IMEI-003', itemNumber: '', brand: '苹果', model: 'iPhone 17', productType: '手机', storage: '256GB', color: '冰川蓝' },
];

test('purchase detail machine lookup finds SN, internal number and brand-model phrase', () => {
  assert.deepEqual(filterPurchaseMachines(machines, ' sn-a102 ').map((item) => item.id), ['one']);
  assert.deepEqual(filterPurchaseMachines(machines, 'eq-010').map((item) => item.id), ['two']);
  assert.deepEqual(filterPurchaseMachines(machines, 'LENOVO THINKPAD').map((item) => item.id), ['one']);
  assert.deepEqual(filterPurchaseMachines(machines, '7440').map((item) => item.id), ['two']);
  assert.deepEqual(filterPurchaseMachines(machines, '冰川蓝').map((item) => item.id), ['three']);
  assert.deepEqual(filterPurchaseMachines(machines, 'not found'), []);
  assert.equal(filterPurchaseMachines(machines, '').length, 3);
});

test('opening a matched machine focuses its most specific available identifier', () => {
  assert.equal(purchaseMachineFocusTerm(machines[0]), 'SN-A102');
  assert.equal(purchaseMachineFocusTerm({ sn: '', itemNumber: 'EQ-010', brand: 'Dell', model: 'Latitude 7440' }), 'EQ-010');
  assert.equal(purchaseMachineFocusTerm({ sn: '', itemNumber: '', brand: 'Dell', model: 'Latitude 7440' }), 'Dell Latitude 7440');
});
