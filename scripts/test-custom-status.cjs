/** Real route handlers, sessions and SQLite against an isolated temporary database. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const { NextRequest } = require('next/server');
const root = path.resolve(__dirname,'..');
const machineScan=load('src/lib/machine-scan.ts');
assert.deepEqual(machineScan.splitMachineScanTokens('CS-001,CS-002，CS-003;CS-004；CS-005\tCS-006'),['CS-001','CS-002','CS-003','CS-004','CS-005','CS-006']);
assert.equal(machineScan.hasMachineScanDelimiter('CS-001,CS-002'),true);
assert.equal(machineScan.matchesMachineScanSerial(' cs-001， ', 'CS-001'),true);
assert.equal(machineScan.matchesMachineScanSerial('CS-001,CS-002,', 'CS-001'),false);
assert.equal(machineScan.matchesMachineScanSerial('001,', 'CS-001'),false);
assert.equal(machineScan.stripMachineScanSuffix('CS-001， '),'CS-001');
assert.equal(machineScan.stripMachineScanSuffix('ThinkPad '),'ThinkPad ');
assert.equal(machineScan.shouldScanMachineSearchOnEnter('10210U',{batchEnabled:true,searchOnEnter:true}),false);
assert.equal(machineScan.shouldScanMachineSearchOnEnter('CS-001,CS-002',{batchEnabled:true,searchOnEnter:true}),true);
assert.equal(machineScan.shouldScanMachineSearchOnEnter('CS-001',{batchEnabled:true}),true);
assert.equal(machineScan.shouldScanMachineSearchOnEnter('CS-001',{batchEnabled:false}),false);
assert.deepEqual(machineScan.uniqueMachineScanTokens(['CS-001','cs-001','CS-002']),['CS-001','CS-002']);
assert.deepEqual(machineScan.parseMachineSNCsv('\ufeffSN\r\n"CS-001"\r\nCS-002\r\ncs-001\r\n'),{serials:['CS-001','CS-002'],duplicates:['cs-001']});
assert.throws(()=>machineScan.parseMachineSNCsv('机器\r\nCS-001'),/首列应为 SN/);
function load(relative,deps={}) {
  const filename=path.join(root,relative);
  const code=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true},fileName:filename}).outputText;
  const m=new Module(filename,module);m.filename=filename;m.paths=Module._nodeModulePaths(path.dirname(filename));
  const standard=m.require.bind(m);m.require=name=>Object.hasOwn(deps,name)?deps[name]:standard(name);m._compile(code,filename);return m.exports;
}
async function main() {
  const scratchParent=path.join(root,'.tmp');fs.mkdirSync(scratchParent,{recursive:true});const scratch=fs.mkdtempSync(path.join(scratchParent,'custom-status-'));
  const oldPath=process.env.INVENTORY_DB_PATH;process.env.INVENTORY_DB_PATH=path.join(scratch,'inventory.db');let db;
  try {
    const database=load('src/lib/db.ts');db=database.default;let token;
    const api=load('src/lib/api-helpers.ts');
    const auth=load('src/lib/auth.ts',{'@/lib/db':database,'@/lib/api-helpers':api,'next/headers':{cookies:async()=>({get:()=>token?{value:token}:undefined})}});
    const deps={'@/lib/db':database,'@/lib/api-helpers':api,'@/lib/auth':auth,'@/lib/sku-brand':load('src/lib/sku-brand.ts'),'@/lib/sku-display':load('src/lib/sku-display.ts'),'@/lib/machine-scan':machineScan,'@/lib/manual-sku-options':load('src/lib/manual-sku-options.ts'),'@/lib/inventory-movement-labels':load('src/lib/inventory-movement-labels.ts'),'@/lib/rental-duration':load('src/lib/rental-duration.ts')};deps['@/lib/inventory-status']=load('src/lib/inventory-status.ts',deps);deps['@/lib/inventory-purge']=load('src/lib/inventory-purge.ts',{'@/lib/db':database});deps['@/lib/inventory-query']=load('src/lib/inventory-query.ts',deps);
    deps['@/lib/inventory-destinations'] = load('src/lib/inventory-destinations.ts', deps);
    deps['@/lib/inventory-analysis'] = load('src/lib/inventory-analysis.ts', deps);
    deps['@/lib/inventory-status-actions'] = load('src/lib/inventory-status-actions.ts', deps);
    deps['@/lib/rental-order-info'] = load('src/lib/rental-order-info.ts', deps);
    deps['@/lib/rental-settlement'] = load('src/lib/rental-settlement.ts', deps);
    deps['@/lib/rental-term-corrections'] = load('src/lib/rental-term-corrections.ts', deps);
    deps['@/lib/rental-workspace'] = load('src/lib/rental-workspace.ts', deps);
    const names=['purchase-orders','sales','rentals','returns','transfers','after-sales','inventory','inventory/lookup','inventory/status-definitions','inventory/status-records','inventory/status-records/batch','inventory/analysis','inventory/movements'];
    const routes=Object.fromEntries(names.map(name=>[name,load(`src/app/api/${name}/route.ts`,deps)]));
    async function call(name,method,body,expected=200,query='') {
      const req=new NextRequest(`http://localhost/api/${name}${query}`,{method,...(body===undefined?{}:{headers:{'content-type':'application/json'},body:JSON.stringify(body)})});
      const oldError=console.error;if(expected>=400)console.error=()=>{};let response;
      try {response=await routes[name][method](req);} finally {console.error=oldError;}
      const payload=await response.json();assert.equal(response.status,expected,`${name} ${method}: ${JSON.stringify(payload)}`);return payload.data;
    }
    const admin=db.prepare("SELECT id FROM users WHERE role='admin' AND status='active' LIMIT 1").get().id;
    token=auth.createSession(admin);
    db.prepare("INSERT INTO suppliers(id,supplierName) VALUES ('cs-supplier','状态测试供应商')").run();
    db.prepare("INSERT INTO sales_channels(id,channelName) VALUES ('cs-channel','状态测试渠道')").run();
    const warehouse='warehouse_main';
    const machines=Array.from({length:111},(_,i)=>({brand:'ThinkPad',model:'X13',year:2020,cpu:'i5',ram:'16GB',storage:'512GB',screen:'',purchasePrice:1000,sn:`CS-${String(i).padStart(3,'0')}-${i===110?'LATE':'0000'}`}));
    const purchase=await call('purchase-orders','POST',{supplierId:'cs-supplier',purchaseDate:'2026-10-21',purchasedBy:admin,warehouseId:warehouse,status:'completed',items:machines},201);
    assert.equal(db.prepare('SELECT supplierOrderNo FROM purchase_orders WHERE id=?').get(purchase.id).supplierOrderNo,'');
    const machine=index=>db.prepare('SELECT * FROM inventory WHERE sn=?').get(machines[index].sn);
    const lookupParams=new URLSearchParams([['context','sale'],['sn',machine(0).sn],['sn',machine(1).sn]]);
    let multiLookup=await call('inventory/lookup','GET',undefined,200,'?'+lookupParams.toString());
    assert.equal(multiLookup.total,2);assert.deepEqual(new Set(multiLookup.items.map(item=>item.sn)),new Set([machine(0).sn,machine(1).sn]));
    const tooManySerials=new URLSearchParams([['context','inventory'],...Array.from({length:101},(_,index)=>['sn',`CS-${index}`])]);
    await call('inventory/lookup','GET',undefined,400,'?'+tooManySerials.toString());
    const tooManyInventorySerials=new URLSearchParams(Array.from({length:101},(_,index)=>['sn',`CS-${index}`]));
    await call('inventory','GET',undefined,400,'?'+tooManyInventorySerials.toString());
    const explicitInventorySerials=new URLSearchParams([['sn',machine(0).sn],['sn',machine(1).sn]]);
    let multiInventory=await call('inventory','GET',undefined,200,'?'+explicitInventorySerials.toString());
    assert.equal(multiInventory.total,2);assert.deepEqual(new Set(multiInventory.items.map(item=>item.sn)),new Set([machine(0).sn,machine(1).sn]));
    let ordinaryInventorySearch=await call('inventory','GET',undefined,200,'?search='+encodeURIComponent(`${machine(0).sn}, ${machine(1).sn}`));
    assert.equal(ordinaryInventorySearch.total,0,'comma-separated text in ordinary search must not trigger multi-SN mode');
    const definition=await call('inventory/status-definitions','POST',{name:'外部保管',color:'#2563eb'},201);
    const batchIds=[10,11,12].map(index=>machine(index).id);
    let resolved=await call('inventory/status-records/batch','POST',{action:'resolve',serials:[machine(10).sn.toLowerCase(),'CS-UNKNOWN']});
    assert.deepEqual(resolved.eligible.map(item=>item.sn),[machine(10).sn]);assert.equal(resolved.blocked[0].reason,'系统中未找到此 SN');
    resolved=await call('inventory/status-records/batch','POST',{action:'resolve',serials:Array.from({length:101},(_,index)=>`CS-${index}`)},400);
    await call('inventory/status-records/batch','POST',{action:'preview',inventoryIds:[]},400);
    await call('inventory/status-records/batch','POST',{action:'preview',inventoryIds:[...batchIds,batchIds[0]]},400);
    await call('inventory/status-records/batch','POST',{action:'preview',inventoryIds:Array.from({length:101},()=>batchIds[0])},400);
    let batchPreview=await call('inventory/status-records/batch','POST',{action:'preview',inventoryIds:batchIds});assert.equal(batchPreview.eligible.length,3);assert.equal(batchPreview.blocked.length,0);
    const statusCountBeforeConflict=db.prepare('SELECT COUNT(*) n FROM inventory_status_records').get().n;
    db.prepare("UPDATE inventory SET status='sold' WHERE id=?").run(machine(12).id);
    batchPreview=await call('inventory/status-records/batch','POST',{action:'preview',inventoryIds:batchIds});assert.equal(batchPreview.eligible.length,2);assert.equal(batchPreview.blocked.length,1);assert.equal(batchPreview.blocked[0].sn,machine(12).sn);
    await call('inventory/status-records/batch','POST',{action:'register',inventoryIds:batchIds,definitionId:definition.id,reason:'批次状态',location:'批量登记点'},409);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM inventory_status_records').get().n,statusCountBeforeConflict);assert.equal(machine(10).status,'in_stock');assert.equal(machine(11).status,'in_stock');
    const partialBatch=await call('inventory/status-records/batch','POST',{action:'register',inventoryIds:batchPreview.eligible.map(item=>item.id),definitionId:definition.id,reason:'批次状态',location:'批量登记点'},201);
    assert.equal(partialBatch.count,2);assert.equal(machine(10).status,'custom');assert.equal(machine(11).status,'custom');assert.equal(machine(12).status,'sold');
    for(const index of [10,11])await call('inventory/status-records','PATCH',{inventoryId:machine(index).id,action:'restore',resultNote:'部分批量测试恢复'});
    db.prepare("UPDATE inventory SET status='in_stock' WHERE id=?").run(machine(12).id);
    const statusCountBeforeFailure=db.prepare('SELECT COUNT(*) n FROM inventory_status_records').get().n;
    db.exec("CREATE TRIGGER cs_batch_force_failure BEFORE INSERT ON inventory_movements WHEN NEW.movementType='custom_status_start' BEGIN SELECT RAISE(ABORT,'forced batch failure'); END");
    await call('inventory/status-records/batch','POST',{action:'register',inventoryIds:batchIds,definitionId:definition.id,reason:'批次状态',location:'批量登记点'},400);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM inventory_status_records').get().n,statusCountBeforeFailure);for(const index of [10,11,12])assert.equal(machine(index).status,'in_stock');
    db.exec('DROP TRIGGER cs_batch_force_failure');
    const batchResult=await call('inventory/status-records/batch','POST',{action:'register',inventoryIds:batchIds,definitionId:definition.id,reason:'批次状态',location:'批量登记点'},201);
    assert.equal(batchResult.count,3);assert.equal(batchResult.items.length,3);
    for(const index of [10,11,12]){
      assert.equal(machine(index).status,'custom');assert(machine(index).currentStatusRecordId);
      const movement=db.prepare("SELECT snapshot FROM inventory_movements WHERE inventoryId=? AND movementType='custom_status_start'").get(machine(index).id);
      assert.equal(JSON.parse(movement.snapshot).cpu,'i5');
      await call('inventory/status-records','PATCH',{inventoryId:machine(index).id,action:'restore',resultNote:'批量测试恢复'});
    }
    assert.equal(db.prepare("SELECT COUNT(*) n FROM inventory_status_records WHERE inventoryId IN (?,?,?)").get(...batchIds).n,5);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM inventory_movements WHERE inventoryId IN (?,?,?) AND movementType='custom_status_start'").get(...batchIds).n,5);
    const register=index=>call('inventory/status-records','POST',{
      inventoryId:machine(index).id,definitionId:definition.id,reason:'测试原因',location:'维修点',expectedReturnDate:'2026-10-25',
      locationType:'warehouse',businessCapabilities:{sales:true,rentals:true,transfers:true,supplierReturns:true},
    },201);
    await call('inventory/status-records','POST',{inventoryId:machine(0).id,definitionId:definition.id},201);
    const blankStatus=db.prepare('SELECT reason,location FROM inventory_status_records WHERE id=?').get(machine(0).currentStatusRecordId);
    assert.equal(blankStatus.reason,'');assert.equal(blankStatus.location,'');
    assert.equal(db.prepare("SELECT note FROM inventory_movements WHERE inventoryId=? AND movementType='custom_status_start'").get(machine(0).id).note,'外部保管');
    assert.equal(machine(0).status,'custom');assert(machine(0).currentStatusRecordId);
    await call('inventory/status-records','POST',{inventoryId:machine(0).id,definitionId:definition.id,reason:'重复',location:'重复'},400);
    let result=await call('inventory/lookup','GET',undefined,200,'?context=sale&q='+encodeURIComponent(machine(0).sn));assert.equal(result.total,0);
    result=await call('inventory','GET',undefined,200,`?status=custom&customStatusId=${definition.id}`);assert.equal(result.total,1);assert.equal(result.items[0].customStatusName,'外部保管');
    result = await call('inventory/analysis', 'GET', undefined, 200, '?status=all');
    assert.equal(result.summary.custom, 1);
    assert.equal(result.summary.customCost, 1000);
    assert.equal(result.byCustomStatus[0].name, '外部保管');
    assert.equal(result.byDestination.find(group => group.id === 'unverified').count, 1);
    assert.equal(result.details.find(row => row.id === machine(0).id).destination, 'unverified');
    await call('inventory/status-records','PATCH',{inventoryId:machine(0).id,action:'restore'},400);
    await call('inventory/status-records','PATCH',{inventoryId:machine(0).id,action:'restore',resultNote:'已取回'});assert.equal(machine(0).status,'in_stock');assert.equal(machine(0).currentStatusRecordId,null);
    await call('inventory/status-definitions','PATCH',{id:definition.id,allowStockOperations:true});
    await register(0);await register(1);await register(2);await register(3);await register(4);await register(5);
    result=await call('inventory/lookup','GET',undefined,200,'?context=sale&q=0000');assert.equal(result.total,110);assert.equal(result.items.length,8);
    result=await call('inventory/lookup','GET',undefined,200,'?context=exchange&q=LATE');assert.equal(result.total,1);assert.equal(result.items[0].sn,machine(110).sn);
    result=await call('inventory/lookup','GET',undefined,200,'?context=inventory&q=%25');assert.equal(result.total,0);
    result=await call('inventory/lookup','GET',undefined,200,'?context=inventory&q=%5F');assert.equal(result.total,0);
    result=await call('inventory/lookup','GET',undefined,200,'?context=inventory&q=CS-000');assert.equal(result.total,0,'SN middle fragments are not suffix matches');
    const saleBody=index=>({saleChannelId:'cs-channel',saleOrderNo:'CS-SALE-'+index,saleDate:'2026-10-21',items:[{inventoryId:machine(index).id,sellingPrice:1800}]});
    // Eligibility is copied to each status record at registration time; definition edits do not retroactively change it.
    db.prepare('UPDATE inventory_status_records SET allowSales=0 WHERE id=?').run(machine(0).currentStatusRecordId);
    await call('sales','POST',saleBody(0),400);assert.equal(machine(0).status,'custom');
    db.prepare('UPDATE inventory_status_records SET allowSales=1 WHERE id=?').run(machine(0).currentStatusRecordId);
    await call('inventory/status-records', 'POST', {
      inventoryId: machine(15).id, definitionId: definition.id, locationType: 'external', location: '寄卖柜台',
      responsiblePerson: '寄卖方', businessCapabilities: { sales: true, rentals: false, transfers: true, supplierReturns: false },
    }, 201);
    const originalRecords = [0, 15].map(index => db.prepare('SELECT * FROM inventory_status_records WHERE id=?').get(machine(index).currentStatusRecordId));
    const warehouseAge = async id => (await call('inventory', 'GET', undefined, 200, '?inventoryId=' + id)).items[0].daysInWarehouse;
    const ageBeforeSale = await warehouseAge(machine(0).id);
    const sale = await call('sales', 'POST', { ...saleBody(0), items: [...saleBody(0).items, ...saleBody(15).items] }, 201);
    const cancelSale = (expected = 200) => call('sales', 'PATCH', { id: sale.id, action: 'cancel', cancelReason: '测试撤销' }, expected);
    // Old sale ledgers did not store statusFrom. The closure and original snapshot still identify the status.
    db.prepare("UPDATE inventory_movements SET statusFrom=NULL WHERE movementType='sale' AND referenceId=? AND inventoryId=?").run(sale.id, machine(0).id);
    const externalId = originalRecords[1].id;
    const setClosingSale = db.prepare('UPDATE inventory_status_records SET closingReferenceId=? WHERE id=?');
    setClosingSale.run('another-sale', externalId);
    await cancelSale(400);
    setClosingSale.run(sale.id, externalId);
    db.prepare('UPDATE inventory_status_records SET allowRentals=1 WHERE id=?').run(externalId);
    await cancelSale(400);
    for (const original of originalRecords) {
      assert.deepEqual(db.prepare('SELECT status,currentStatusRecordId FROM inventory WHERE id=?').get(original.inventoryId),
        { status: 'sold', currentStatusRecordId: null });
      assert.ok(db.prepare('SELECT closedAt FROM inventory_status_records WHERE id=?').get(original.id).closedAt);
    }
    assert.equal(db.prepare("SELECT COUNT(*) n FROM inventory_movements WHERE movementType='sale_cancel' AND referenceId=?").get(sale.id).n, 0);
    db.prepare('UPDATE inventory_status_records SET allowRentals=0 WHERE id=?').run(externalId);
    await cancelSale();
    await cancelSale();
    assert.equal(await warehouseAge(machine(0).id), ageBeforeSale, 'cancelling a sale preserves the original warehouse stay');
    assert.equal(await warehouseAge(machine(15).id), null, 'an external consignment remains outside after cancellation');
    for (const original of originalRecords) {
      assert.deepEqual(db.prepare('SELECT status,currentStatusRecordId FROM inventory WHERE id=?').get(original.inventoryId),
        { status: 'custom', currentStatusRecordId: original.id });
      assert.deepEqual(db.prepare('SELECT * FROM inventory_status_records WHERE id=?').get(original.id), original);
      const movements = db.prepare("SELECT statusFrom,statusTo,toWarehouseId FROM inventory_movements WHERE movementType='sale_cancel' AND referenceId=? AND inventoryId=?").all(sale.id, original.inventoryId);
      assert.deepEqual(movements, [{ statusFrom: 'sold', statusTo: 'custom', toWarehouseId: original.locationType === 'warehouse' ? warehouse : null }]);
      const restored = await call('sales', 'GET', undefined, 200, '?search=' + encodeURIComponent(machine(original.id === externalId ? 15 : 0).sn));
      assert.equal(restored.items[0].destination, original.id === externalId ? 'external' : 'current_stock');
      assert.equal(restored.items[0].allowRentals, Boolean(original.allowRentals));
    }
    const rental=await call('rentals','POST',{inventoryId:machine(1).id,customerName:'测试',customerPhone:'10000',customerAddress:'测试地址',handlerUserId:admin,salespersonName:'测试业务员',sourceType:'offline',rentalStartDate:'2026-10-21',rentalEndDate:'2026-10-25',rentalType:'day',rentalUnitPrice:100,deposit:500},201);
    assert.equal(machine(1).status,'renting');assert.equal(machine(1).currentStatusRecordId,null);
    await call('rentals','PATCH',{id:rental.id,action:'return',returnDate:'2026-10-25',returnType:'正常归还',returnWarehouseId:warehouse});assert.equal(machine(1).status,'in_stock');
    const supplierReturn=await call('returns','POST',{inventoryIds:[machine(2).id],returnReason:'测试退货',refundAmount:1000},201);
    assert.equal(machine(2).status,'returning');assert(machine(2).currentStatusRecordId,'supplier return application must retain status registration');
    await call('returns','PATCH',{id:supplierReturn.id,action:'complete'});assert.equal(machine(2).status,'returned');assert.equal(machine(2).currentStatusRecordId,null);
    const returnStatusEnd=db.prepare("SELECT * FROM inventory_movements WHERE inventoryId=? AND movementType='custom_status_end'").get(machine(2).id);assert.equal(returnStatusEnd.statusFrom,'returning');assert.equal(returnStatusEnd.statusTo,'returned');assert.equal(JSON.parse(returnStatusEnd.snapshot).statusRecord.location,'维修点');
    db.prepare("INSERT INTO warehouses(id,code,name,warehouseName,status,isDefault) VALUES ('cs-target','CS-TARGET','状态测试仓','状态测试仓','active',0)").run();
    const transfer=await call('transfers','POST',{sourceWarehouseId:warehouse,targetWarehouseId:'cs-target',inventoryIds:[machine(3).id]},201);
    assert(machine(3).currentStatusRecordId);await call('sales','POST',saleBody(3),400);
    await call('returns','POST',{inventoryIds:[machine(3).id],returnReason:'占用测试',refundAmount:1000},400);
    await call('rentals','POST',{inventoryId:machine(3).id,customerName:'测试',customerPhone:'10000',customerAddress:'地址',handlerUserId:admin,salespersonName:'测试业务员',sourceType:'offline',rentalStartDate:'2026-10-21',rentalEndDate:'2026-10-25',rentalType:'day',rentalUnitPrice:100},400);await call('inventory/status-records','PATCH',{inventoryId:machine(3).id,action:'restore',resultNote:'不应允许'},400);
    result=await call('inventory/lookup','GET',undefined,200,'?context=status-register&q='+encodeURIComponent(machine(3).sn));assert.equal(result.total,0);
    await call('sales','POST',saleBody(9),201);const occupiedExchange=await call('after-sales','POST',{inventoryId:machine(9).id,issueType:'占用换机',resolutionType:'exchange'},201);await call('after-sales','PATCH',{id:occupiedExchange.id,action:'receive',condition:'外观完好'});
    await call('after-sales','PATCH',{id:occupiedExchange.id,action:'reserve_exchange',replacementInventoryId:machine(3).id,expectedReplacementInventoryId:null},400);assert.equal(machine(9).status,'after_sale');
    assert.equal(db.prepare('SELECT status FROM after_sale_records WHERE id=?').get(occupiedExchange.id).status,'received');
    await call('after-sales','PATCH',{id:occupiedExchange.id,action:'cancel',originalReturnedToCustomer:true});
    await call('transfers', 'PATCH', { id: transfer.id, action: 'approve' });
    await call('transfers', 'PATCH', { id: transfer.id, action: 'start_transit' });
    assert(machine(3).currentStatusRecordId, 'dispatch preserves the registration until receipt');
    await call('transfers','PATCH',{id:transfer.id,action:'complete'});assert.equal(machine(3).warehouseId,'cs-target');assert.equal(machine(3).status,'in_stock');assert.equal(machine(3).currentStatusRecordId,null);
    // A downstream log failure rolls back status closure, sale and inventory as one unit.
    db.exec("CREATE TRIGGER cs_force_failure BEFORE INSERT ON inventory_movements WHEN NEW.movementType='sale' BEGIN SELECT RAISE(ABORT,'forced test failure'); END");
    const recordBefore=machine(4).currentStatusRecordId;await call('sales','POST',saleBody(4),500);assert.equal(machine(4).status,'custom');assert.equal(machine(4).currentStatusRecordId,recordBefore);assert.equal(db.prepare('SELECT closedAt FROM inventory_status_records WHERE id=?').get(recordBefore).closedAt,null);db.exec('DROP TRIGGER cs_force_failure');
    // Exchange can use an eligible custom machine and must end its previous registration.
    await call('sales','POST',saleBody(6),201);const afterSale=await call('after-sales','POST',{inventoryId:machine(6).id,issueType:'测试换货',resolutionType:'exchange'},201);
    await call('after-sales','PATCH',{id:afterSale.id,action:'receive',condition:'外观完好'});
    await call('after-sales','PATCH',{id:afterSale.id,action:'start_processing'});
    await call('after-sales','PATCH',{id:afterSale.id,action:'reserve_exchange',replacementInventoryId:machine(5).id,expectedReplacementInventoryId:null});
    assert.equal(machine(5).status,'custom');assert(machine(5).currentStatusRecordId);
    await call('after-sales','PATCH',{id:afterSale.id,action:'ship_exchange',shippingTrackingNo:'CS-EXCHANGE-TRACKING',confirmedReplacementSn:machine(5).sn,expectedReplacementInventoryId:machine(5).id,resolutionNote:'测试换机'});assert.equal(machine(5).status,'sold');assert.equal(machine(5).currentStatusRecordId,null);
    await register(13);
    const rollbackTransfer = await call('transfers', 'POST', {
      sourceWarehouseId: warehouse, targetWarehouseId: 'cs-target', inventoryIds: [machine(13).id],
    }, 201);
    const advance = (action, status = 200) => call('transfers', 'PATCH', { id: rollbackTransfer.id, action }, status);
    await advance('approve');
    await advance('start_transit');
    db.exec("CREATE TRIGGER cs_transfer_failure BEFORE INSERT ON inventory_movements WHEN NEW.movementType='transfer_in' BEGIN SELECT RAISE(ABORT,'forced transfer failure'); END");
    const activeBefore = machine(13).currentStatusRecordId;
    await advance('complete', 400);
    assert.equal(machine(13).status, 'custom');
    assert.equal(machine(13).currentStatusRecordId, activeBefore);
    assert.equal(machine(13).warehouseId, warehouse);
    assert.equal(db.prepare('SELECT closedAt FROM inventory_status_records WHERE id=?').get(activeBefore).closedAt, null);
    assert.equal(db.prepare('SELECT status FROM transfers WHERE id=?').get(rollbackTransfer.id).status, 'in_transit');
    db.exec('DROP TRIGGER cs_transfer_failure');
    await advance('complete');
    assert.equal(machine(13).currentStatusRecordId, null);
    assert.equal(machine(13).warehouseId, 'cs-target');

    // A legacy shipment can be signed for even if its old status lacks location proof and a dispatch timestamp.
    await register(14);
    const legacyMachine = machine(14);
    const legacyRequest = { sourceWarehouseId: warehouse, targetWarehouseId: 'cs-target', inventoryIds: [legacyMachine.id] };
    const legacyTransfer = await call('transfers', 'POST', legacyRequest, 201);
    const patchLegacy = (action, status = 200) => call('transfers', 'PATCH', { id: legacyTransfer.id, action }, status);
    await patchLegacy('approve');
    const oldSnapshot = db.prepare('SELECT definitionSnapshot FROM inventory_status_records WHERE id=?').get(legacyMachine.currentStatusRecordId);
    const setSnapshot = db.prepare('UPDATE inventory_status_records SET definitionSnapshot=? WHERE id=?');
    setSnapshot.run('{}', legacyMachine.currentStatusRecordId);
    await patchLegacy('start_transit', 400);
    setSnapshot.run(oldSnapshot.definitionSnapshot, legacyMachine.currentStatusRecordId);
    await patchLegacy('start_transit');
    setSnapshot.run('{}', legacyMachine.currentStatusRecordId);
    db.prepare("DELETE FROM inventory_movements WHERE referenceType='transfer' AND referenceId=? AND movementType='transfer_out'").run(legacyTransfer.id);
    await call('transfers', 'POST', legacyRequest, 400);
    await patchLegacy('complete');
    assert.equal(machine(14).warehouseId, 'cs-target');
    assert.equal(machine(14).currentStatusRecordId, null);
    assert.equal(machine(14).status, 'in_stock');
    const legacyMoves = db.prepare("SELECT movementType FROM inventory_movements WHERE referenceType='transfer' AND referenceId=? AND movementType IN ('transfer_out','transfer_in')").pluck().all(legacyTransfer.id);
    assert.deepEqual(legacyMoves, ['transfer_in']);

    await call('inventory/status-definitions','PATCH',{id:definition.id,isActive:false});
    result=await call('inventory/lookup','GET',undefined,200,'?context=sale&q='+encodeURIComponent(machine(4).sn));assert.equal(result.total,1,'disabled definition retains existing permissions');
    result=await call('sales','GET',undefined,200,'?search='+encodeURIComponent(machine(4).sn));assert.equal(result.items[0].customStatusName,'外部保管');
    result=await call('rentals','GET',undefined,200,'?resource=inventory&search='+encodeURIComponent(machine(4).sn));assert.equal(result.items[0].customStatusName,'外部保管');
    await call('inventory/status-records','POST',{inventoryId:machine(7).id,definitionId:definition.id,reason:'原因',location:'地点'},400);
    await call('inventory/status-records','PATCH',{inventoryId:machine(4).id,action:'restore',resultNote:'停用后仍可归还'});
    // Warehouse users cannot create statuses, and lookup cannot disclose another warehouse.
    db.prepare("INSERT INTO users(id,username,password,role,status) VALUES ('cs-viewer','cs-viewer','test','warehouse_manager','active')").run();db.prepare("INSERT INTO user_warehouses(userId,warehouseId) VALUES ('cs-viewer','warehouse_main')").run();token=auth.createSession('cs-viewer');
    await call('inventory/status-definitions','POST',{name:'越权'},403);await call('inventory/status-records','POST',{},403);await call('inventory/status-records/batch','POST',{action:'resolve',serials:[machine(3).sn]},403);
    await call('inventory/status-records/batch','POST',{action:'preview',inventoryIds:[machine(3).id]},403);
    for(const context of ['sale','rental','after-sale','exchange','supplier-return','status-register'])await call('inventory/lookup','GET',undefined,403,'?context='+context+'&q=0000');
    await call('inventory/lookup','GET',undefined,403,'?context=inventory&warehouseId=cs-target&q=0000');
    result=await call('inventory/lookup','GET',undefined,200,'?context=inventory&q='+encodeURIComponent(machine(3).sn));assert.equal(result.total,0);
    token=auth.createSession(admin);const before=db.prepare('SELECT COUNT(*) n FROM inventory_status_records').get().n;database.initDatabase();assert.equal(db.prepare('SELECT COUNT(*) n FROM inventory_status_records').get().n,before);
    assert.equal(db.pragma('integrity_check',{simple:true}),'ok');assert.deepEqual(db.pragma('foreign_key_check'),[]);
    console.log('PASS inventory status: batch preview and limits, eligible subset, stale-state conflict, atomic rollback, per-machine history, warehouse permissions; existing status lifecycle and business regression suite');
  } finally {
    if(db?.open)db.close();if(oldPath===undefined)delete process.env.INVENTORY_DB_PATH;else process.env.INVENTORY_DB_PATH=oldPath;
    assert(path.resolve(scratch).startsWith(path.resolve(scratchParent)+path.sep));fs.rmSync(scratch,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});

