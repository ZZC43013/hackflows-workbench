// Shared, XSS-safe DOM inspector renderer reused by both standalone viewer (app.js) and console workbench (console.js).
import {
  buildNetSummary,
  getKeyNetsAndTestPoints,
  getBoardEngineeringNote,
} from './component-model.js';

const SIGNAL_PALETTE = [
  '#ff6b00', '#22c55e', '#e879f9', '#f59e0b', '#14b8a6',
  '#a78bfa', '#f472b6', '#84cc16', '#38bdf8', '#fbbf24',
];

export function getNetColor(netName, idx = 0) {
  const n = (netName || '').toUpperCase().trim();
  if (n === 'RST' || n.includes('NRST')) return '#ff6b00';
  if (n === 'G' || n.includes('GND')) return '#38bdf8';
  if (n === 'V' || n.includes('VCC') || n.includes('VDD') || n.includes('3V3') || n.includes('5V') || n.includes('VBUS')) return '#ef4444';
  let hash = idx;
  for (let i = 0; i < n.length; i++) hash = (hash * 31 + n.charCodeAt(i)) >>> 0;
  return SIGNAL_PALETTE[hash % SIGNAL_PALETTE.length];
}

/**
 * Render unified component inspector (single scroll container, zero nested scrollbars).
 *
 * @param {HTMLElement} container
 * @param {object} payload
 * @param {object} actions
 */
export function renderInspectorContent(container, payload, actions = {}) {
  if (!container) return;
  const {
    component: comp = null,
    candidates = [],
    activeNet = null,
    selectedPad = null,
    netSummary = null,
    netEndpoints = null,
    catalog = null,
    netsData = null,
    projectName = '',
    componentCount = 0,
    xray3d = false,
    meterContext = null, // Optional console meter context: { active, isLive, latest, canSave, onSave }
  } = payload || {};

  container.textContent = '';
  container.dataset.designator = comp ? comp.designator : '';
  container.dataset.activeNet = activeNet || '';
  container.dataset.selectedPad = selectedPad || '';

  // Ambiguous hit candidate picker
  if (!comp && candidates && candidates.length > 0) {
    const title = document.createElement('div');
    title.className = 'insp-empty-title';
    title.textContent = `点击位置有 ${candidates.length} 个候选器件，请选择：`;
    container.appendChild(title);

    const list = document.createElement('div');
    list.className = 'candidate-list';
    for (const c of candidates) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'candidate-btn';
      const left = document.createElement('strong');
      left.className = 'candidate-des';
      left.textContent = c.designator;
      const right = document.createElement('span');
      right.className = 'candidate-meta';
      right.textContent = `${c.primarySpec} · ${c.shortFootprint}`;
      btn.append(left, right);
      btn.addEventListener('click', () => actions.onSelectComponent?.(c.designator, { focus: false, source: 'inspector' }));
      list.appendChild(btn);
    }
    container.appendChild(list);
    return;
  }

  // Empty state
  if (!comp) {
    const empty = document.createElement('div');
    empty.className = 'insp-empty';
    empty.textContent = componentCount > 0
      ? `已加载 ${componentCount} 个器件。点击板面器件查看规格、关键网络与可跳转测点；点空板或按 Esc 清空。`
      : '尚未选中器件。';
    container.appendChild(empty);
    return;
  }

  const effectiveNetSummary = activeNet
    ? (netSummary || (netsData && netEndpoints ? buildNetSummary(netsData, netEndpoints, activeNet) : null))
    : null;
  const { keyNets, directTestPoints } = getKeyNetsAndTestPoints(comp, netEndpoints, catalog);
  const engNote = getBoardEngineeringNote(comp, { projectName, netEndpoints });

  // ---------- 1. First Screen: Header (Designator + Spec + Category + Copy) ----------
  const head = document.createElement('div');
  head.className = 'comp-head';
  const titleRow = document.createElement('div');
  titleRow.className = 'comp-title-row';

  const desEl = document.createElement('span');
  desEl.className = 'comp-des';
  desEl.textContent = comp.designator;

  const specEl = document.createElement('span');
  specEl.className = 'comp-spec';
  specEl.textContent = comp.primarySpec;

  const kindEl = document.createElement('span');
  kindEl.className = 'comp-kind';
  kindEl.textContent = comp.category.label;

  titleRow.append(desEl, specEl, kindEl);

  const copyTarget = comp.mpn || comp.device || comp.primarySpec;
  if (copyTarget && copyTarget !== '未提供') {
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn copy-btn';
    copyBtn.textContent = '复制';
    copyBtn.title = `复制 ${copyTarget}`;
    copyBtn.addEventListener('click', () => {
      navigator.clipboard?.writeText(copyTarget).then(() => {
        copyBtn.textContent = '已复制';
        setTimeout(() => { copyBtn.textContent = '复制'; }, 1200);
      }).catch(() => {});
    });
    titleRow.appendChild(copyBtn);
  }
  head.appendChild(titleRow);
  container.appendChild(head);

  // Compact metadata line
  const metaRow = document.createElement('div');
  metaRow.className = 'comp-meta-row';
  for (const txt of [
    `封装 ${comp.shortFootprint}`,
    `${comp.pinCount} 脚`,
    comp.sideText,
    `中心 (${comp.x.toFixed(1)}, ${comp.y.toFixed(1)}) mm`,
    `旋转 ${comp.rotation}°`,
  ]) {
    const s = document.createElement('span');
    s.textContent = txt;
    metaRow.appendChild(s);
  }
  container.appendChild(metaRow);

  // ---------- 2. Testpoint Design Expectation Card + Quick Confirm (when TP selected) ----------
  if (comp.testPoint) {
    const tpCard = document.createElement('div');
    tpCard.className = 'tp-card';
    const tpTitle = document.createElement('div');
    tpTitle.className = 'tp-card-title';
    tpTitle.textContent = `测点设计预期（非实测） · 网络 ${comp.testPoint.net}`;
    const tpCond = document.createElement('div');
    tpCond.textContent = `条件：${comp.testPoint.condition || '未提供'}`;
    const tpExp = document.createElement('div');
    tpExp.textContent = `设计预期：${comp.testPoint.expected || '未提供'}（静态设计参考，不可据此判定 F2 故障）`;
    const tpMeas = document.createElement('div');
    tpMeas.className = 'tp-measured';

    if (meterContext && meterContext.latest) {
      const modeTag = meterContext.isLive ? '当前仪表实时读数（待确认归属）' : '当前为模拟读数（仅演示，非实测）';
      tpMeas.textContent = `${modeTag}：${meterContext.latest.value} ${meterContext.latest.unit}`;
    } else {
      tpMeas.textContent = '用户确认实测：未测量（需表笔接触后手动确认记录）';
    }
    tpCard.append(tpTitle, tpCond, tpExp, tpMeas);

    if (meterContext && typeof meterContext.onSave === 'function') {
      const actionRow = document.createElement('div');
      actionRow.className = 'tp-card-actions';
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'btn btn-sm btn-accent';
      saveBtn.dataset.action = 'inline-confirm-tp';
      saveBtn.textContent = meterContext.isLive ? '确认表笔位置并记录实测' : '确认记录当前模拟读数';
      saveBtn.disabled = !meterContext.canSave;
      saveBtn.title = meterContext.canSave
        ? `将当前读数记录到 ${comp.designator}`
        : '请先开启实时连接或模拟读数并等待新采样';
      saveBtn.addEventListener('click', () => meterContext.onSave());
      actionRow.appendChild(saveBtn);
      tpCard.appendChild(actionRow);
    }
    container.appendChild(tpCard);
  }

  // ---------- 3. Active Net Trace Card (Layer legend + Full net + Bottom X-ray/Flip + Endpoints) ----------
  if (activeNet && effectiveNetSummary) {
    const netBox = document.createElement('div');
    netBox.className = 'active-net-box';
    netBox.dataset.net = activeNet;

    const netHead = document.createElement('div');
    netHead.className = 'active-net-head';

    const netLabel = document.createElement('div');
    netLabel.className = 'active-net-title';
    const dot = document.createElement('span');
    dot.className = 'net-dot';
    dot.style.background = getNetColor(activeNet, 0);
    const strongNet = document.createElement('strong');
    strongNet.textContent = `追线网络 ${activeNet}`;
    const pinBadge = selectedPad ? document.createElement('span') : null;
    if (pinBadge) {
      pinBadge.className = 'pin-selected-badge';
      pinBadge.textContent = `选中 ${comp.designator}.${selectedPad}`;
    }
    netLabel.append(dot, strongNet);
    if (pinBadge) netLabel.appendChild(pinBadge);

    const exitNetBtn = document.createElement('button');
    exitNetBtn.type = 'button';
    exitNetBtn.className = 'btn btn-sm';
    exitNetBtn.dataset.action = 'exit-net';
    exitNetBtn.textContent = '退出追线';
    exitNetBtn.addEventListener('click', () => actions.onToggleNet?.(activeNet, null));
    netHead.append(netLabel, exitNetBtn);

    // Layer legend (clearly differentiates Top solid vs Bottom dashed + Vias)
    const legend = document.createElement('div');
    legend.className = 'net-legend';
    const topItem = document.createElement('span');
    topItem.className = 'legend-item';
    topItem.innerHTML = `<i class="swatch-solid"></i>顶层实线 ${effectiveNetSummary.topTrackCount}`;
    const botItem = document.createElement('span');
    botItem.className = 'legend-item';
    botItem.innerHTML = `<i class="swatch-dashed"></i>底层虚线 ${effectiveNetSummary.bottomTrackCount}`;
    const viaItem = document.createElement('span');
    viaItem.className = 'legend-item';
    viaItem.innerHTML = `<i class="swatch-via"></i>换层过孔 ${effectiveNetSummary.viaCount}`;
    legend.append(topItem, botItem, viaItem);

    // Quick view actions: Full net + Bottom X-ray / Flip bottom when bottom traces exist
    const netActions = document.createElement('div');
    netActions.className = 'net-actions';

    const btnFitNet = document.createElement('button');
    btnFitNet.type = 'button';
    btnFitNet.className = 'btn btn-sm';
    btnFitNet.dataset.action = 'focus-net';
    btnFitNet.textContent = '查看全网';
    btnFitNet.addEventListener('click', () => actions.onFocusNet?.(activeNet));
    netActions.appendChild(btnFitNet);

    if (effectiveNetSummary.hasBottomTraces) {
      const btnXray = document.createElement('button');
      btnXray.type = 'button';
      btnXray.className = `btn btn-sm${xray3d ? ' active' : ''}`;
      btnXray.dataset.action = 'toggle-xray';
      btnXray.textContent = xray3d ? '退出透视' : '透视看底层';
      btnXray.addEventListener('click', () => actions.onToggleXray?.(!xray3d));
      netActions.appendChild(btnXray);

      const btnBottom = document.createElement('button');
      btnBottom.type = 'button';
      btnBottom.className = 'btn btn-sm';
      btnBottom.dataset.action = 'view-bottom';
      btnBottom.textContent = '翻转底视图';
      btnBottom.addEventListener('click', () => actions.onSetCamera?.('bottom'));
      netActions.appendChild(btnBottom);
    }

    const epTitle = document.createElement('div');
    epTitle.className = 'net-sub-label';
    epTitle.textContent = `直接同网端点 (${effectiveNetSummary.endpoints.length})，点击跳转：`;

    const epList = document.createElement('div');
    epList.className = 'endpoint-list';
    for (const ep of effectiveNetSummary.endpoints) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isCurComp = ep.designator === comp.designator;
      const isCurPin = isCurComp && selectedPad && ep.padNumber === String(selectedPad);
      btn.className = `endpoint-btn${isCurPin ? ' selected-pin' : isCurComp ? ' current' : ''}`;
      btn.dataset.jumpDesignator = ep.designator;
      btn.dataset.jumpPad = ep.padNumber;
      btn.textContent = `${ep.designator}.${ep.padNumber}`;
      btn.title = isCurComp ? `当前器件引脚 ${ep.padNumber}` : `跳转到 ${ep.designator}.${ep.padNumber}`;
      btn.addEventListener('click', () => {
        if (!isCurComp) {
          actions.onSelectComponent?.(ep.designator, {
            focus: true,
            activeNet: null,
            selectedPad: ep.padNumber,
            source: 'net-jump',
          });
        } else {
          actions.onToggleNet?.(activeNet, ep.padNumber);
        }
      });
      epList.appendChild(btn);
    }

    netBox.append(netHead, legend, netActions, epTitle, epList);
    container.appendChild(netBox);
  }

  // ---------- 4. First Screen: Key Nets & Jumpable Same-Net Test Points ----------
  if (keyNets.length > 0) {
    const block = document.createElement('div');
    block.className = 'insp-section';
    const label = document.createElement('div');
    label.className = 'insp-section-label';
    label.textContent = `关键网络 (${keyNets.length}) · 点击单网追线`;
    const chips = document.createElement('div');
    chips.className = 'chip-list';
    for (const net of keyNets.slice(0, 12)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `net-chip${activeNet === net ? ' active' : ''}`;
      btn.dataset.net = net;
      const pinOnNet = comp.pins.find((p) => p.net === net);
      btn.textContent = pinOnNet && comp.pinCount > 1 ? `${net} (${pinOnNet.padNumber})` : net;
      btn.title = `点击切换高亮网络 ${net}`;
      btn.addEventListener('click', () => actions.onToggleNet?.(net, pinOnNet?.padNumber || null));
      chips.appendChild(btn);
    }
    if (keyNets.length > 12) {
      const more = document.createElement('span');
      more.className = 'chip-more';
      more.textContent = `+${keyNets.length - 12} 见引脚详情`;
      chips.appendChild(more);
    }
    block.append(label, chips);
    container.appendChild(block);
  }

  if (directTestPoints.length > 0) {
    const block = document.createElement('div');
    block.className = 'insp-section';
    const label = document.createElement('div');
    label.className = 'insp-section-label';
    label.textContent = '可跳转测点（直接同网）';
    const chips = document.createElement('div');
    chips.className = 'chip-list';
    for (const tp of directTestPoints.slice(0, 8)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tp-jump-chip';
      btn.dataset.jumpTp = tp.designator;
      btn.textContent = `${tp.designator} · ${tp.net}`;
      btn.title = `直接同网测点，点击定位到 ${tp.designator}`;
      btn.addEventListener('click', () => {
        actions.onSelectComponent?.(tp.designator, { focus: true, activeNet: null, source: 'net-jump' });
      });
      chips.appendChild(btn);
    }
    block.append(label, chips);
    container.appendChild(block);
  }

  // ---------- 5. Engineering Notes (Only when backed by current project evidence) ----------
  if (engNote && engNote.items.length > 0) {
    const noteBox = document.createElement('div');
    noteBox.className = 'eng-note-box';
    const noteHead = document.createElement('div');
    noteHead.className = 'eng-note-head';
    noteHead.textContent = `工程说明 · 来源：${engNote.source}`;
    noteBox.appendChild(noteHead);

    for (const item of engNote.items) {
      const row = document.createElement('div');
      row.className = 'eng-note-row';
      const badge = document.createElement('span');
      badge.className = `eng-badge ${item.kind}`;
      badge.textContent = item.label;
      const txt = document.createElement('span');
      txt.textContent = item.text;
      row.append(badge, txt);
      noteBox.appendChild(row);
    }
    container.appendChild(noteBox);
  }

  // ---------- 6. Details: Pin Table (No inner scroll box — scrolls with single outer container) ----------
  if (comp.pins.length > 0) {
    const pinDetails = document.createElement('details');
    pinDetails.className = 'comp-details';
    pinDetails.dataset.section = 'pins';
    // Keep compact components (<= 6 pins) open by default; large ICs like 48-pin U1 fold pin table into details per V3 first-screen spec, auto-open if a pin is selected
    pinDetails.open = comp.pins.length <= 6 || Boolean(selectedPad);

    const pinSummary = document.createElement('summary');
    pinSummary.textContent = `引脚与网络详情 (${comp.pins.length} 脚 · 点击引脚行高亮单网)`;
    pinDetails.appendChild(pinSummary);

    const table = document.createElement('table');
    table.className = 'pin-table';
    const thead = document.createElement('thead');
    const hr = document.createElement('tr');
    for (const h of ['引脚', '网络', '直接同网端点']) {
      const th = document.createElement('th');
      th.textContent = h;
      hr.appendChild(th);
    }
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    for (const pin of comp.pins) {
      const tr = document.createElement('tr');
      const hasNet = Boolean(pin.net);
      const isSelectedPinRow = hasNet && pin.net === activeNet && (!selectedPad || String(selectedPad) === pin.padNumber);
      tr.className = `pin-row${hasNet ? ' clickable' : ''}${hasNet && pin.net === activeNet ? ' active-net' : ''}${isSelectedPinRow ? ' selected-pin-row' : ''}`;
      tr.dataset.pad = pin.padNumber;
      tr.dataset.net = pin.net || '';

      const tdPad = document.createElement('td');
      tdPad.className = 'pin-num';
      tdPad.textContent = pin.padNumber || '-';

      const tdNet = document.createElement('td');
      tdNet.className = `pin-net${hasNet ? '' : ' nc'}`;
      tdNet.textContent = hasNet ? pin.net : '未连接 (NC)';

      const tdPeers = document.createElement('td');
      tdPeers.className = 'pin-peers';
      if (hasNet) {
        const peers = (netEndpoints?.get(pin.net) || [])
          .filter((e) => !(e.designator === comp.designator && e.padNumber === pin.padNumber))
          .map((e) => `${e.designator}.${e.padNumber}`);
        tdPeers.textContent = peers.length > 0
          ? peers.slice(0, 3).join(', ') + (peers.length > 3 ? ` +${peers.length - 3}` : '')
          : '仅此焊盘';
        tr.addEventListener('click', () => actions.onToggleNet?.(pin.net, pin.padNumber));
      } else {
        tdPeers.textContent = '—';
      }

      tr.append(tdPad, tdNet, tdPeers);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    pinDetails.appendChild(table);
    container.appendChild(pinDetails);
  }

  // ---------- 7. Details: Manufacturer Specs & Cross-View Navigation ----------
  const specDetails = document.createElement('details');
  specDetails.className = 'comp-details';
  specDetails.dataset.section = 'specs';
  const specSummary = document.createElement('summary');
  specSummary.textContent = '厂商资料与完整参数';
  specDetails.appendChild(specSummary);

  const kv = document.createElement('div');
  kv.className = 'detail-kv';
  const addKv = (k, v) => {
    if (!v) return;
    const dk = document.createElement('span');
    dk.className = 'detail-k';
    dk.textContent = k;
    const dv = document.createElement('span');
    dv.className = 'detail-v';
    dv.textContent = v;
    kv.append(dk, dv);
  };
  addKv('完整封装', comp.footprint);
  addKv('厂商料号', comp.mpn || '未提供');
  addKv('制造商', comp.manufacturer || '未提供');
  if (comp.supplier || comp.supplierPart) {
    addKv('供应商料号', [comp.supplier, comp.supplierPart].filter(Boolean).join(' · '));
  }
  if (comp.type) addKv('类型', comp.type);
  if (comp.smd) addKv('贴装方式', comp.smd === 'Yes' ? 'SMD 贴片' : '直插 / 非贴片');
  if (comp.padCenterX !== null && comp.padCenterY !== null) {
    addKv('1脚/焊盘中心', `(${comp.padCenterX.toFixed(3)}, ${comp.padCenterY.toFixed(3)}) mm`);
  }
  if (comp.linkInfo) {
    const dk = document.createElement('span');
    dk.className = 'detail-k';
    dk.textContent = '外部资料';
    const dv = document.createElement('span');
    dv.className = 'detail-v';
    const a = document.createElement('a');
    a.href = comp.linkInfo.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.className = 'detail-link';
    a.textContent = `${comp.linkInfo.label} ↗`;
    dv.appendChild(a);
    kv.append(dk, dv);
  }
  if (comp.conflicts.length > 0) {
    addKv('来源冲突', comp.conflicts.join('；'));
  }
  specDetails.appendChild(kv);

  const crossRow = document.createElement('div');
  crossRow.className = 'cross-nav-row';
  const btnSch = document.createElement('button');
  btnSch.type = 'button';
  btnSch.className = 'btn btn-sm';
  btnSch.textContent = '原理图定位';
  btnSch.addEventListener('click', () => actions.onLocateSchematic?.(comp.designator));
  const btnPcb = document.createElement('button');
  btnPcb.type = 'button';
  btnPcb.className = 'btn btn-sm';
  btnPcb.textContent = '2D PCB 定位';
  btnPcb.addEventListener('click', () => actions.onLocatePcb?.(comp.designator));
  crossRow.append(btnSch, btnPcb);
  specDetails.appendChild(crossRow);

  container.appendChild(specDetails);
}
