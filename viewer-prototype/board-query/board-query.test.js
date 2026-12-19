'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createBoardQuery,
  BoardQueryError,
  ERROR_CODES,
} = require('./index');
const { runCli } = require('./cli');

function withTempDir(fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hackflows-board-query-'));
  try {
    return fn(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function writeJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(obj, null, 2), 'utf8');
}

test('hackflows 样本：查询 TP4 器件与 TP4 的 1 脚，区分器件中心与焊盘中心且标为设计预期', () => {
  const board = createBoardQuery();

  const compRes = board.queryDesignator('TP4');
  assert.equal(compRes.source.projectName, 'hackflows');
  assert.equal(compRes.source.exportedAt, '2026-12-18T04:23:03.510Z');
  assert.equal(compRes.units, 'mm');
  assert.equal(compRes.componentCenter.x, 45);
  assert.equal(compRes.componentCenter.y, 64);
  assert.equal(compRes.componentCenter.coordinateKind, 'component_center');
  assert.deepEqual(compRes.nets, ['RST']);

  const padRes = board.queryPad('TP4', '1');
  assert.equal(padRes.source.projectName, 'hackflows');
  assert.equal(padRes.source.exportedAt, '2026-12-18T04:23:03.510Z');
  assert.equal(padRes.designator, 'TP4');
  assert.equal(padRes.padNumber, '1');
  assert.equal(padRes.net, 'RST');
  assert.equal(padRes.units, 'mm');

  // 区分器件中心 (45, 64) mm 与焊盘中心 (45.001, 64) mm
  assert.equal(padRes.componentCenter.x, 45);
  assert.equal(padRes.componentCenter.y, 64);
  assert.equal(padRes.padCenter.x, 45.001);
  assert.equal(padRes.padCenter.y, 64);
  assert.equal(padRes.padCenter.layer, 12);
  assert.equal(padRes.padCenter.layerName, 'Multi-Layer');
  assert.equal(padRes.offsetFromComponentCenter.dx, 0.001);
  assert.equal(padRes.offsetFromComponentCenter.dy, 0);

  // 正常档 USB 供电对 GND 约 3.3V 是设计预期，不能标为实测或据此判定 F2
  assert.ok(padRes.testPointSpec);
  assert.equal(padRes.testPointSpec.applicable, true);
  assert.equal(padRes.testPointSpec.valueKind, 'design_expectation');
  assert.equal(padRes.testPointSpec.isMeasured, false);
  assert.equal(padRes.testPointSpec.canConcludeFault, false);
  assert.equal(padRes.testPointSpec.condition, '正常档，USB供电，相对GND');
  assert.equal(padRes.testPointSpec.expected, '约3.3V');
  assert.match(padRes.testPointSpec.disclaimer, /设计预期/);
  assert.match(padRes.testPointSpec.disclaimer, /F2/);
});

test('hackflows 样本：RST 网络反查列出全部 6 个相关器件与焊盘及适用测点', () => {
  const board = createBoardQuery();
  const netRes = board.queryNet('RST');

  assert.equal(netRes.source.projectName, 'hackflows');
  assert.equal(netRes.source.exportedAt, '2026-12-18T04:23:03.510Z');
  assert.equal(netRes.net, 'RST');
  assert.equal(netRes.units, 'mm');
  assert.equal(netRes.componentCount, 6);
  assert.equal(netRes.padCount, 6);

  const pairs = netRes.pads
    .map((p) => `${p.designator}:${p.padNumber}`)
    .sort();
  assert.deepEqual(pairs, [
    'C7:1',
    'F2:1',
    'J2:4',
    'R4:2',
    'TP4:1',
    'U1:7',
  ]);

  assert.equal(netRes.testPoints.length, 1);
  assert.equal(netRes.testPoints[0].designator, 'TP4');
  assert.equal(netRes.testPoints[0].componentCenter.x, 45);
  assert.equal(netRes.testPoints[0].componentCenter.y, 64);
  assert.equal(netRes.testPoints[0].testPointSpec.isMeasured, false);
  assert.equal(netRes.testPoints[0].testPointSpec.canConcludeFault, false);
});

test('hackflows 样本：一致性核验通过（69 唯一器件、15 测点，记录焊盘中心相对器件中心偏移）', () => {
  const board = createBoardQuery();
  const report = board.verify({ expectedCounts: { components: 69, testPoints: 15 } });

  assert.equal(report.ok, true);
  assert.equal(report.errorCount, 0);
  assert.equal(report.counts.uniqueDesignatorCount, 69);
  assert.equal(report.counts.duplicateDesignatorCount, 0);
  assert.equal(report.counts.testPointCount, 15);
  assert.equal(report.counts.csvTestPointCount, 15);
  assert.equal(report.counts.boardJsonPartCount, 69);
  assert.equal(report.counts.boardJsonTestPointCount, 15);
  assert.equal(report.references.applicable, true);

  const tp4Check = report.testPointChecks.find((tp) => tp.designator === 'TP4');
  assert.ok(tp4Check);
  assert.equal(tp4Check.exportNet, 'RST');
  assert.equal(tp4Check.netConsistent, true);
  assert.equal(tp4Check.componentCenterConsistent, true);
  assert.equal(tp4Check.componentCenter.x, 45);
  assert.equal(tp4Check.componentCenter.y, 64);
  assert.equal(tp4Check.padCenter.x, 45.001);
  assert.equal(tp4Check.padCenter.y, 64);
  assert.equal(tp4Check.padToComponentDelta.dx, 0.001);

  // 确认显式列出焊盘中心相对器件中心偏移的差异来源
  const padOffsetNotices = report.notices.filter(
    (n) => n.type === 'pad_center_vs_component_center_offset',
  );
  assert.equal(padOffsetNotices.length, 15);
  assert.ok(
    report.notices.some((n) => n.type === 'nets_file_not_listed_in_manifest'),
  );
});

test('未知位号、未知焊盘与未知网络明确报错，不猜值', () => {
  const board = createBoardQuery();

  assert.throws(
    () => board.queryDesignator('TP99'),
    (err) => err instanceof BoardQueryError && err.code === ERROR_CODES.UNKNOWN_DESIGNATOR,
  );
  assert.throws(
    () => board.queryPad('TP4', '2'),
    (err) => err instanceof BoardQueryError && err.code === ERROR_CODES.UNKNOWN_PAD,
  );
  assert.throws(
    () => board.queryPad('UNKNOWN_IC', '1'),
    (err) => err instanceof BoardQueryError && err.code === ERROR_CODES.UNKNOWN_DESIGNATOR,
  );
  assert.throws(
    () => board.queryNet('NON_EXISTENT_NET'),
    (err) => err instanceof BoardQueryError && err.code === ERROR_CODES.UNKNOWN_NET,
  );
});

test('缺文件：缺失 manifest.json、缺失同目录网表文件或缺失参考文件时明确报错', () => {
  withTempDir((tmpDir) => {
    // 1. 缺失 manifest.json
    assert.throws(
      () =>
        createBoardQuery({
          repoRoot: tmpDir,
          manifestPath: 'exports/missing/manifest.json',
        }),
      (err) => err instanceof BoardQueryError && err.code === ERROR_CODES.MISSING_FILE,
    );

    // 2. 有 manifest.json 但同目录缺失 *_nets.json
    const manifestPath = path.join(tmpDir, 'exports', 'demo', 'manifest.json');
    writeJson(manifestPath, {
      exportedAt: '2026-12-18T05:00:00.000Z',
      project: { name: 'demo', uuid: 'demo-uuid' },
      pcbs: [{ index: 0, name: 'PCB1' }],
      files: [],
    });
    assert.throws(
      () =>
        createBoardQuery({
          repoRoot: tmpDir,
          manifestPath: 'exports/demo/manifest.json',
        }),
      (err) => err instanceof BoardQueryError && err.code === ERROR_CODES.MISSING_FILE,
    );

    // 3. 显式传入缺失的参考 CSV
    writeJson(path.join(tmpDir, 'exports', 'demo', 'pcb_1_PCB1_nets.json'), {
      pcbName: 'PCB1',
      units: 'mm',
      componentCount: 1,
      components: [
        {
          designator: 'TP1',
          name: 'TP',
          x: 10,
          y: 20,
          layer: 1,
          rotation: 0,
          nets: ['SIG'],
          pins: [{ padNumber: '1', net: 'SIG', x: 10, y: 20, layer: 12 }],
        },
      ],
    });
    assert.throws(
      () =>
        createBoardQuery({
          repoRoot: tmpDir,
          manifestPath: 'exports/demo/manifest.json',
          testPointsCsvPath: 'missing/testpoints.csv',
        }),
      (err) => err instanceof BoardQueryError && err.code === ERROR_CODES.MISSING_FILE,
    );
  });
});

test('重复位号：verify 报出重复位号错误，查询重复位号及关联网络拒绝猜值', () => {
  withTempDir((tmpDir) => {
    writeJson(path.join(tmpDir, 'manifest.json'), {
      exportedAt: '2026-12-18T05:00:00.000Z',
      project: { name: 'dup-board', uuid: 'dup-uuid' },
      pcbs: [{ index: 0, name: 'PCB1' }],
      files: [],
    });
    writeJson(path.join(tmpDir, 'pcb_1_PCB1_nets.json'), {
      pcbName: 'PCB1',
      units: 'mm',
      componentCount: 2,
      components: [
        {
          designator: 'TP4',
          name: 'TP',
          x: 45,
          y: 64,
          layer: 1,
          rotation: 0,
          nets: ['RST'],
          pins: [{ padNumber: '1', net: 'RST', x: 45, y: 64, layer: 12 }],
        },
        {
          designator: 'TP4',
          name: 'TP',
          x: 46,
          y: 64,
          layer: 1,
          rotation: 0,
          nets: ['RST'],
          pins: [{ padNumber: '1', net: 'RST', x: 46, y: 64, layer: 12 }],
        },
      ],
    });

    const board = createBoardQuery({
      repoRoot: tmpDir,
      manifestPath: 'manifest.json',
    });

    const report = board.verify();
    assert.equal(report.ok, false);
    assert.equal(report.counts.actualComponentEntries, 2);
    assert.equal(report.counts.uniqueDesignatorCount, 1);
    assert.equal(report.counts.duplicateDesignatorCount, 1);
    assert.ok(
      report.errors.some(
        (e) => e.type === 'duplicate_designator' && e.designator === 'TP4' && e.count === 2,
      ),
    );
    assert.ok(
      report.errors.some((e) => e.type === 'declared_component_count_mismatch'),
    );

    assert.throws(
      () => board.queryDesignator('TP4'),
      (err) => err instanceof BoardQueryError && err.code === ERROR_CODES.DUPLICATE_DESIGNATOR,
    );
    assert.throws(
      () => board.queryPad('TP4', '1'),
      (err) => err instanceof BoardQueryError && err.code === ERROR_CODES.DUPLICATE_DESIGNATOR,
    );
    assert.throws(
      () => board.queryNet('RST'),
      (err) => err instanceof BoardQueryError && err.code === ERROR_CODES.DUPLICATE_DESIGNATOR,
    );
  });
});

test('网络不一致：测点导出网络与参考文件冲突时 verify 报错，查询不沿用旧预期', () => {
  withTempDir((tmpDir) => {
    writeJson(path.join(tmpDir, 'manifest.json'), {
      exportedAt: '2026-12-18T05:00:00.000Z',
      project: { name: 'hackflows', uuid: 'mismatch-uuid' },
      pcbs: [{ index: 0, name: 'PCB1' }],
      files: [],
    });
    writeJson(path.join(tmpDir, 'pcb_1_PCB1_nets.json'), {
      pcbName: 'PCB1',
      units: 'mm',
      componentCount: 1,
      components: [
        {
          designator: 'TP4',
          name: 'TP',
          x: 45,
          y: 64,
          layer: 1,
          rotation: 0,
          nets: ['WRONG_NET'],
          pins: [{ padNumber: '1', net: 'WRONG_NET', x: 45.001, y: 64, layer: 12 }],
        },
      ],
    });
    fs.writeFileSync(
      path.join(tmpDir, 'tp.csv'),
      '版本,位号,网络,X_mm,Y_mm,板面,条件,预期\n0.6,TP4,RST,45,64,Top,正常档，USB供电，相对GND,约3.3V\n',
      'utf8',
    );
    writeJson(path.join(tmpDir, 'board.json'), {
      board_id: 'hackflows-v0.6',
      parts: {
        TP4: {
          x_mm: 45,
          y_mm: 64,
          rotation_deg: 0,
          side: 'Top',
          model: 'TP',
          net: 'RST',
          condition: '正常档，USB供电，相对GND',
          expected: '约3.3V',
        },
      },
    });

    const board = createBoardQuery({
      repoRoot: tmpDir,
      manifestPath: 'manifest.json',
      testPointsCsvPath: 'tp.csv',
      boardJsonPath: 'board.json',
    });

    const report = board.verify();
    assert.equal(report.ok, false);
    const netErrors = report.errors.filter((e) => e.type === 'test_point_net_mismatch');
    assert.equal(netErrors.length, 2); // vs tp.csv 和 vs board.json
    assert.equal(netErrors[0].designator, 'TP4');
    assert.equal(netErrors[0].exportNet, 'WRONG_NET');
    assert.equal(netErrors[0].referenceNet, 'RST');

    // 查询 TP4 1 脚应返回实际网络 WRONG_NET，且拒绝套用 RST 的约 3.3V 设计预期
    const padRes = board.queryPad('TP4', '1');
    assert.equal(padRes.net, 'WRONG_NET');
    assert.equal(padRes.testPointSpec.applicable, false);
    assert.equal(padRes.testPointSpec.reason, 'net_mismatch');
    assert.equal(padRes.testPointSpec.expected, null);
    assert.equal(padRes.testPointSpec.condition, null);
  });
});

test('新工程不硬编码 69/15 数量，且拒绝将旧板 hackflows-v0.6 预期套给新工程', () => {
  withTempDir((tmpDir) => {
    writeJson(path.join(tmpDir, 'manifest.json'), {
      exportedAt: '2026-12-19T08:00:00.000Z',
      project: { name: 'mini-sensor-v1', uuid: 'mini-uuid' },
      pcbs: [{ index: 0, name: 'MainPCB' }],
      files: [],
    });
    writeJson(path.join(tmpDir, 'pcb_1_MainPCB_nets.json'), {
      pcbName: 'MainPCB',
      units: 'mm',
      componentCount: 2,
      components: [
        {
          designator: 'U1',
          name: 'SENSOR',
          x: 10,
          y: 10,
          layer: 1,
          rotation: 0,
          nets: ['VDD_1V8'],
          pins: [{ padNumber: '1', net: 'VDD_1V8', x: 9.5, y: 10, layer: 1 }],
        },
        {
          designator: 'TP1',
          name: 'TP',
          x: 20,
          y: 10,
          layer: 1,
          rotation: 0,
          nets: ['VDD_1V8'],
          pins: [{ padNumber: '1', net: 'VDD_1V8', x: 20, y: 10, layer: 12 }],
        },
      ],
    });

    // 1. 不附带旧板参考文件时：新工程仅 2 器件 1 测点也能正常通过 verify
    const cleanBoard = createBoardQuery({
      repoRoot: tmpDir,
      manifestPath: 'manifest.json',
    });
    const cleanReport = cleanBoard.verify();
    assert.equal(cleanReport.ok, true);
    assert.equal(cleanReport.counts.uniqueDesignatorCount, 2);
    assert.equal(cleanReport.counts.testPointCount, 1);
    const tp1Clean = cleanBoard.queryPad('TP1', '1');
    assert.equal(tp1Clean.net, 'VDD_1V8');
    assert.equal(tp1Clean.testPointSpec.applicable, false);
    assert.equal(tp1Clean.testPointSpec.expected, null);

    // 2. 即使显式传入旧板 项目资料/调试验收/测点.csv 与 team-kit/board.json，也必须拒绝套用旧板预期
    const oldCsv = path.resolve(__dirname, '..', '..', '项目资料/调试验收/测点.csv');
    const oldBoardJson = path.resolve(__dirname, '..', '..', 'team-kit', 'board.json');
    const crossBoard = createBoardQuery({
      repoRoot: tmpDir,
      manifestPath: 'manifest.json',
      testPointsCsvPath: oldCsv,
      boardJsonPath: oldBoardJson,
    });
    const crossReport = crossBoard.verify();
    assert.equal(crossReport.ok, false);
    assert.equal(crossReport.references.applicable, false);
    assert.equal(crossReport.references.reason, 'project_mismatch');
    assert.ok(crossReport.errors.some((e) => e.type === 'reference_project_mismatch'));

    const tp1Cross = crossBoard.queryDesignator('TP1');
    assert.equal(tp1Cross.testPointSpec.applicable, false);
    assert.equal(tp1Cross.testPointSpec.reason, 'project_mismatch');
    assert.equal(tp1Cross.testPointSpec.expected, null);
    assert.equal(tp1Cross.testPointSpec.condition, null);
  });
});

test('坐标不一致：区分器件中心偏差报错', () => {
  withTempDir((tmpDir) => {
    writeJson(path.join(tmpDir, 'manifest.json'), {
      exportedAt: '2026-12-18T05:00:00.000Z',
      project: { name: 'hackflows', uuid: 'coord-uuid' },
      pcbs: [{ index: 0, name: 'PCB1' }],
      files: [],
    });
    writeJson(path.join(tmpDir, 'pcb_1_PCB1_nets.json'), {
      pcbName: 'PCB1',
      units: 'mm',
      componentCount: 1,
      components: [
        {
          designator: 'TP4',
          name: 'TP',
          x: 46,
          y: 64,
          layer: 1,
          rotation: 0,
          nets: ['RST'],
          pins: [{ padNumber: '1', net: 'RST', x: 46.001, y: 64, layer: 12 }],
        },
      ],
    });
    fs.writeFileSync(
      path.join(tmpDir, 'tp.csv'),
      '版本,位号,网络,X_mm,Y_mm,板面,条件,预期\n0.6,TP4,RST,45,64,Top,正常档，USB供电，相对GND,约3.3V\n',
      'utf8',
    );

    const board = createBoardQuery({
      repoRoot: tmpDir,
      manifestPath: 'manifest.json',
      testPointsCsvPath: 'tp.csv',
      referenceProjectName: 'hackflows',
    });
    const report = board.verify();
    assert.equal(report.ok, false);
    assert.ok(
      report.errors.some(
        (e) =>
          e.type === 'component_center_mismatch' &&
          e.designator === 'TP4' &&
          e.delta.dx === 1,
      ),
    );
  });
});

test('CLI 入口：支持 pad / net / verify 查询及未知位号非零退出码', () => {
  const padOut = runCli(['pad', 'TP4', '1']);
  assert.equal(padOut.exitCode, 0);
  const padJson = JSON.parse(padOut.stdout);
  assert.equal(padJson.designator, 'TP4');
  assert.equal(padJson.padNumber, '1');
  assert.equal(padJson.net, 'RST');
  assert.equal(padJson.componentCenter.x, 45);
  assert.equal(padJson.padCenter.x, 45.001);
  assert.equal(padJson.testPointSpec.isMeasured, false);

  const dotPadOut = runCli(['pad', 'TP4.1', '--compact']);
  assert.equal(dotPadOut.exitCode, 0);
  assert.equal(JSON.parse(dotPadOut.stdout).net, 'RST');

  const netOut = runCli(['net', 'RST']);
  assert.equal(netOut.exitCode, 0);
  assert.equal(JSON.parse(netOut.stdout).padCount, 6);

  const verifyOut = runCli(['verify']);
  assert.equal(verifyOut.exitCode, 0);
  assert.equal(JSON.parse(verifyOut.stdout).ok, true);

  const unknownOut = runCli(['designator', 'NO_SUCH_PART']);
  assert.equal(unknownOut.exitCode, 1);
  const errJson = JSON.parse(unknownOut.stderr);
  assert.equal(errJson.error.code, ERROR_CODES.UNKNOWN_DESIGNATOR);
});
