import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../../cmdb2label.html', import.meta.url), 'utf8');

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}`);
  assert.notEqual(start, -1, `Function ${name} must exist`);
  const asyncPrefixStart = source.slice(Math.max(0, start - 6), start) === 'async ' ? start - 6 : start;
  const bodyStart = source.indexOf('{', start);
  let depth = 0;
  for (let index = bodyStart; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}') depth -= 1;
    if (depth === 0) return source.slice(asyncPrefixStart, index + 1);
  }
  throw new Error(`Function ${name} body is not closed`);
}

function createHtmlHelpers(labelConfig = null) {
  const constantsStart = html.indexOf('const REQUIRED_FIELDS');
  const constantsEnd = html.indexOf('const API_BASE', constantsStart);
  assert.ok(constantsStart >= 0 && constantsEnd > constantsStart, 'manual parser constants must exist');

  const script = [
    html.slice(constantsStart, constantsEnd),
    extractFunction(html, 'decodeBase64UrlJson'),
    extractFunction(html, 'stripBom'),
    extractFunction(html, 'uniqueStrings'),
    extractFunction(html, 'readLabelAliases'),
    extractFunction(html, 'buildAliasLookup'),
    extractFunction(html, 'getAliasPriority'),
    extractFunction(html, 'getAliasMatch'),
    extractFunction(html, 'normalizeHeader'),
    extractFunction(html, 'getHeaderLine'),
    extractFunction(html, 'parseCsv'),
    extractFunction(html, 'detectDelimiter'),
    extractFunction(html, 'isHierarchicalModelDisplayName'),
    extractFunction(html, 'splitHierarchicalModelDisplay'),
    'const ALIAS_LOOKUP = buildAliasLookup();',
    extractFunction(html, 'isBlankRow'),
    extractFunction(html, 'mapSingleColumnCsv'),
    extractFunction(html, 'mapCsvHeaders'),
    extractFunction(html, 'validateCsvRow'),
    extractFunction(html, 'parseManualDevice'),
    extractFunction(html, 'encodeUtf8'),
    'globalThis.detectDelimiter = detectDelimiter;',
    'globalThis.mapCsvHeaders = mapCsvHeaders;',
    'globalThis.mapSingleColumnCsv = mapSingleColumnCsv;',
    'globalThis.validateCsvRow = validateCsvRow;',
    'globalThis.parseManualDevice = parseManualDevice;',
    'globalThis.encodeUtf8 = encodeUtf8;'
  ].join('\n');

  const encodedConfig = labelConfig
    ? Buffer.from(JSON.stringify(labelConfig), 'utf8').toString('base64url')
    : '';
  const sandbox = {
    TextDecoder,
    TextEncoder,
    atob: (value) => Buffer.from(value, 'base64').toString('binary'),
    document: labelConfig ? {
      getElementById: (id) => id === 'labelConfig' ? {
        getAttribute: (name) => name === 'data-label-config' ? encodedConfig : ''
      } : null
    } : undefined
  };
  vm.runInNewContext(script, sandbox, { filename: 'cmdb2label-manual-parser.vm.js' });
  return sandbox;
}

const helpers = createHtmlHelpers();
const parseManualDevice = helpers.parseManualDevice;

function createDiagnosticUiSandbox() {
  const constantsStart = html.indexOf("const API_BASE =");
  const constantsEnd = html.indexOf('const QR_VERSION_SPECS', constantsStart);
  assert.ok(constantsStart >= 0 && constantsEnd > constantsStart, 'API constants must exist');
  const script = [
    constantsStart >= 0 ? html.slice(constantsStart, constantsEnd) : '',
    extractFunction(html, 'getDebugLevel'),
    extractFunction(html, 'getDiagnosticSourceType'),
    extractFunction(html, 'resolveDevicesThroughBackend'),
    extractFunction(html, 'buildResolveStatusText')
  ].join('\n');
  const calls = [];
  const storage = new Map();
  const diagnostics = [];
  const sandbox = {
    calls,
    sessionStorage: {
      getItem: (key) => storage.has(key) ? storage.get(key) : null,
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key)
    },
    getCsrfToken: async () => 'csrf-token',
    diag: (...args) => diagnostics.push(args),
    fetch: async (url, options) => {
      calls.push({ url, options });
      return {
        ok: true,
        status: 200,
        headers: {
          get: (name) => String(name).toLowerCase() === 'x-request-id' ? 'request-ui-1' : ''
        },
        json: async () => ({ ok: true, devices: [], errors: [], meta: { inputCount: 0, outputCount: 0, cmdbuildRestCalls: 0 } })
      };
    },
    diagnostics
  };
  vm.runInNewContext(`${script}\nglobalThis.resolveDevicesThroughBackend = resolveDevicesThroughBackend;\nglobalThis.getDebugLevel = getDebugLevel;\nglobalThis.buildResolveStatusText = buildResolveStatusText;`, sandbox, { filename: 'cmdb2label-diagnostic-ui.vm.js' });
  return sandbox;
}

function createDiagnosticTrailSandbox() {
  const script = [
    'const MAX_DIAGNOSTIC_MESSAGES = 60;',
    'let validationErrors = [];',
    'let diagnosticMessages = [];',
    'let deviceList = [];',
    'let resolving = false;',
    extractFunction(html, 'getDebugLevel'),
    extractFunction(html, 'sanitizeDiagnosticText'),
    extractFunction(html, 'sanitizeDiagnosticValue'),
    extractFunction(html, 'sanitizeDiagnosticDetails'),
    extractFunction(html, 'formatDiagnosticValue'),
    extractFunction(html, 'formatDiagnosticMessage'),
    extractFunction(html, 'renderValidationErrors'),
    extractFunction(html, 'clearDiagnosticMessages'),
    extractFunction(html, 'updateActionState'),
    extractFunction(html, 'setValidationErrors'),
    extractFunction(html, 'diag'),
    'globalThis.diag = diag;',
    'globalThis.sanitizeDiagnosticDetails = sanitizeDiagnosticDetails;',
    'globalThis.formatDiagnosticMessage = formatDiagnosticMessage;',
    'globalThis.setValidationErrors = setValidationErrors;',
    'globalThis.clearDiagnosticMessages = clearDiagnosticMessages;',
    'globalThis.setDeviceListForTest = () => { deviceList = [{}]; resolving = false; };'
  ].join('\n');
  const storage = new Map();
  const summary = {
    visible: false,
    classes: new Set(),
    classList: {
      add: (name) => {
        summary.classes.add(name);
        if (name === 'show') summary.visible = true;
      },
      remove: (name) => {
        summary.classes.delete(name);
        if (name === 'show') summary.visible = false;
      },
      contains: (name) => summary.classes.has(name),
      toggle: (name, force) => {
        const enabled = force === undefined ? !summary.classes.has(name) : Boolean(force);
        if (enabled) summary.classes.add(name);
        else summary.classes.delete(name);
        if (name === 'show') summary.visible = enabled;
        return enabled;
      }
    },
    title: ''
  };
  const title = {
    set textContent(value) {
      summary.title = value;
    },
    get textContent() {
      return summary.title;
    }
  };
  const list = {
    items: [],
    set innerHTML(value) {
      this.items = [];
    },
    appendChild: (item) => list.items.push(item.textContent)
  };
  const btnGenerate = { disabled: true };
  const btnPrint = { disabled: false };
  const sandbox = {
    console: { info: () => {} },
    sessionStorage: {
      getItem: (key) => storage.has(key) ? storage.get(key) : null,
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key)
    },
    document: {
      createElement: () => ({ textContent: '' }),
      getElementById: (id) => ({
        validationSummary: summary,
        validationSummaryTitle: title,
        validationErrors: list,
        btnGenerate,
        btnPrint
      }[id] || null)
    },
    getRendered: () => ({
      visible: summary.visible,
      diagnosticOnly: summary.classList.contains('diagnostic-only'),
      title: summary.title,
      items: list.items.slice(),
      btnGenerate,
      btnPrint
    })
  };
  vm.runInNewContext(script, sandbox, { filename: 'cmdb2label-diagnostic-trail.vm.js' });
  return sandbox;
}

test('diagnostic resolve mode is session-scoped and sends request header', async () => {
  const sandbox = createDiagnosticUiSandbox();
  sandbox.sessionStorage.setItem('cmdb2labelDebug', 'Verbose');
  const payload = await sandbox.resolveDevicesThroughBackend([{ sn: 'SN-SECRET' }], 'Вставка CSV', {
    source: 'Вставка CSV',
    headerMapping: { sn: 'Серийный номер' }
  });

  assert.equal(sandbox.getDebugLevel(), 'Verbose');
  assert.equal(payload.requestId, 'request-ui-1');
  assert.equal(sandbox.calls[0].options.headers['X-CMDB2Label-Diagnostic'], 'Verbose');
  assert.deepEqual(sandbox.diagnostics, []);
  const body = JSON.parse(sandbox.calls[0].options.body);
  assert.deepEqual(body.diagnosticContext.headerMapping, { sn: 'Серийный номер' });
  assert.equal(sandbox.buildResolveStatusText('Обогащение: 1 строк', payload.requestId), 'Обогащение: 1 строк; requestId request-ui-1');
});

test('diagnostic resolve error preserves backend request id', async () => {
  const sandbox = createDiagnosticUiSandbox();
  sandbox.fetch = async (url, options) => {
    sandbox.calls.push({ url, options });
    return {
      ok: false,
      status: 503,
      headers: {
        get: (name) => String(name).toLowerCase() === 'x-request-id' ? 'request-ui-503' : ''
      },
      json: async () => ({ ok: false, message: 'CMDBuild upstream unavailable.' })
    };
  };

  await assert.rejects(
    sandbox.resolveDevicesThroughBackend([{ sn: 'SN-SECRET' }], 'Вставка CSV', {}),
    (error) => {
      assert.equal(error.message, 'CMDBuild upstream unavailable.');
      assert.equal(error.requestId, 'request-ui-503');
      return true;
    }
  );
});

test('diagnostic trail follows off basic verbose selector and does not block actions', () => {
  const sandbox = createDiagnosticTrailSandbox();

  sandbox.diag('Basic', 'csv_import', { rows: 1 });
  assert.deepEqual(sandbox.getRendered().items, []);

  sandbox.sessionStorage.setItem('cmdb2labelDebug', 'Basic');
  sandbox.setDeviceListForTest();
  sandbox.setValidationErrors([]);
  sandbox.diag('Basic', 'csv_import', { rows: 1, validRows: 1 });
  sandbox.diag('Verbose', 'csv_row_valid', { row: 2, valueLengths: { inv: 7, sn: 5 } });
  let rendered = sandbox.getRendered();
  assert.equal(rendered.visible, true);
  assert.equal(rendered.diagnosticOnly, true);
  assert.equal(rendered.title, 'Диагностика текущей сессии:');
  assert.equal(rendered.items.length, 1);
  assert.match(rendered.items[0], /Диагностика Basic: csv_import/);
  assert.equal(rendered.btnGenerate.disabled, false);

  sandbox.sessionStorage.setItem('cmdb2labelDebug', 'Verbose');
  sandbox.diag('Verbose', 'csv_row_valid', { row: 2, valueLengths: { inv: 7, sn: 5 } });
  rendered = sandbox.getRendered();
  assert.equal(rendered.items.length, 2);
  assert.match(rendered.items[1], /Диагностика Verbose: csv_row_valid/);
  assert.doesNotMatch(rendered.items.join('\n'), /SN-SECRET|INV-RU-001/);

  sandbox.sessionStorage.removeItem('cmdb2labelDebug');
  sandbox.clearDiagnosticMessages();
  assert.deepEqual(sandbox.getRendered().items, []);
});

test('diagnostic trail redacts sensitive fields and keeps safe counters', () => {
  const sandbox = createDiagnosticTrailSandbox();
  const details = sandbox.sanitizeDiagnosticDetails({
    sn: 'SN-SECRET-001',
    inv: 'INV-SECRET-001',
    model: 'HPE Aruba IAP-207',
    type: 'ТД WiFi',
    token: 'token-secret',
    csrf: 'csrf-secret',
    source: 'customer-secret.csv',
    reason: 'SN-SECRET-001 INV-SECRET-001',
    reasonCode: 'resolve_failed',
    rows: 2,
    validRows: 1,
    missingFields: ['sn', 'inv'],
    valueLengths: { inv: 14, sn: 13 }
  });
  const catalogDetails = sandbox.sanitizeDiagnosticDetails({
    rootFound: false,
    rootFilteredClasses: 0,
    searchableClasses: 0,
    searchClasses: 0,
    truncatedByMaxClasses: true,
    truncatedByMaxSearchClasses: true,
    noSearchableReason: 'root_subtree_empty',
    limitName: 'CMDB_LABELS_MAX_REST_CALLS',
    limit: 1010,
    limitExceeded: true,
    restCalls: 1010
  });
  const message = sandbox.formatDiagnosticMessage('csv_import', details);
  const serialized = JSON.stringify(details) + message;

  assert.equal(details.rows, 2);
  assert.equal(details.validRows, 1);
  assert.deepEqual(details.missingFields, ['sn', 'inv']);
  assert.equal(details.reason, undefined);
  assert.equal(details.reasonCode, 'resolve_failed');
  assert.deepEqual(JSON.parse(JSON.stringify(details.valueLengths)), { inv: '14', sn: '13' });
  assert.equal(catalogDetails.rootFound, false);
  assert.equal(catalogDetails.truncatedByMaxSearchClasses, true);
  assert.equal(catalogDetails.noSearchableReason, 'root_subtree_empty');
  assert.equal(catalogDetails.limitName, 'CMDB_LABELS_MAX_REST_CALLS');
  assert.equal(catalogDetails.limitExceeded, true);
  assert.equal(catalogDetails.restCalls, 1010);
  assert.doesNotMatch(serialized, /SN-SECRET|INV-SECRET|HPE Aruba|ТД WiFi|token-secret|csrf-secret|customer-secret/);
});

test('validation summary is a polite live region', () => {
  assert.match(html, /id="validationSummary"[^>]*role="status"/);
  assert.match(html, /id="validationSummary"[^>]*aria-live="polite"/);
});

test('manual input prefers explicit inventory number over Code in CMDBuild dumps', () => {
  const parsed = parseManualDevice(`Code
C2M-CITY-20260523-ARM-001-01
Description
АРМ 01 для Test City 001
Zabbix hostid cache field
Местоположение
Location room for Test City 001
isDisableMon
isMonitor
Критичность
Очень сильно да
Операционная система
zabbix_main_hostid
13734
Email провайдера
Инв. номер
ГКМ1231455
hostname
c2m-arm-city-001-01
ipaddress
192.168.202.35строки1
mgmt
serialnum
C2M-CITY-20260523-ARM-SN-001-01
Модель
HP / HP 1111
Модель2`);

  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.device.inv, 'ГКМ1231455');
  assert.equal(parsed.device.sn, 'C2M-CITY-20260523-ARM-SN-001-01');
  assert.equal(parsed.device.model, 'HP / HP 1111');
});

test('manual input splits CMDB hierarchical type/model display', () => {
  const parsed = parseManualDevice(`Code
7700010000160724
Описание
MAC: 44:48:C1:CD:20:3E
Серийный номер
CNDDJSTGFT
Инвентарный номер
7700010000160724
Тип / Модель
ТД WiFi / HPE Aruba IAP-207`);

  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.device.inv, '7700010000160724');
  assert.equal(parsed.device.sn, 'CNDDJSTGFT');
  assert.equal(parsed.device.type, 'ТД WiFi');
  assert.equal(parsed.device.model, 'HPE Aruba IAP-207');
});

test('manual input explicit type overrides hierarchical display type', () => {
  const parsed = parseManualDevice(`Тип / Модель
Legacy / HP 1111
Тип
Primary`);

  assert.equal(parsed.device.type, 'Primary');
  assert.equal(parsed.device.model, 'HP 1111');
});

test('manual input uses Code as inventory fallback when explicit inventory is absent', () => {
  const parsed = parseManualDevice(`Code
C2M-CITY-20260523-ARM-001-01
serialnum
SN-1
Модель
HP 1111`);

  assert.equal(parsed.device.inv, 'C2M-CITY-20260523-ARM-001-01');
  assert.equal(parsed.device.sn, 'SN-1');
  assert.equal(parsed.device.model, 'HP 1111');
});

test('manual input keeps colon syntax and alias priority', () => {
  const parsed = parseManualDevice(`Code: TECH-1
Инв. номер: INV-1
serialnum: SN-1
Модель: HP 1111`);

  assert.equal(parsed.device.inv, 'INV-1');
  assert.equal(parsed.device.sn, 'SN-1');
  assert.equal(parsed.device.model, 'HP 1111');
});

test('manual input uses aliases injected from backend config', () => {
  const configured = createHtmlHelpers({
    aliases: {
      inv: ['CustomerInventory'],
      model: ['CustomerModel'],
      type: ['CustomerType'],
      sn: ['CustomerSerial']
    }
  });
  const parsed = configured.parseManualDevice(`CustomerInventory
INV-1
CustomerModel
Model 1
CustomerType
Type 1
CustomerSerial
SN-1`);

  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.device.inv, 'INV-1');
  assert.equal(parsed.device.model, 'Model 1');
  assert.equal(parsed.device.type, 'Type 1');
  assert.equal(parsed.device.sn, 'SN-1');
});

test('CSV headers prefer explicit inventory number over technical Code alias', () => {
  const headerResult = helpers.mapCsvHeaders(['Code', 'Инв. номер', 'serialnum', 'Модель', 'Тип']);
  assert.equal(headerResult.errors.length, 0);
  assert.equal(headerResult.mapping.inv, 1);

  const parsed = helpers.validateCsvRow([
    'C2M-CITY-20260523-ARM-001-01',
    'ГКМ1231455',
    'C2M-CITY-20260523-ARM-SN-001-01',
    'HP / HP 1111',
    'HP'
  ], headerResult.mapping, 2);

  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.device.inv, 'ГКМ1231455');
  assert.equal(parsed.device.sn, 'C2M-CITY-20260523-ARM-SN-001-01');
  assert.equal(parsed.device.model, 'HP / HP 1111');
  assert.equal(parsed.device.type, 'HP');
});

test('CSV headers accept customer aliases used by backend config examples', () => {
  const headerResult = helpers.mapCsvHeaders(['Code', 'InventoryId', 'ModelName', 'FactorySN', 'Заводской номер']);
  assert.equal(headerResult.errors.length, 0);
  assert.equal(headerResult.mapping.inv, 1);
  assert.equal(headerResult.mapping.model, 2);
  assert.equal(headerResult.mapping.sn, 3);

  const parsed = helpers.validateCsvRow([
    'TECH-CODE',
    '7700010000160724',
    'HPE Aruba IAP-207',
    'CNDDJSTGFT',
    'NDDJSTGFT'
  ], headerResult.mapping, 2);

  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.device.inv, '7700010000160724');
  assert.equal(parsed.device.model, 'HPE Aruba IAP-207');
  assert.equal(parsed.device.sn, 'CNDDJSTGFT');
});

test('CSV headers use aliases injected from backend config', () => {
  const configured = createHtmlHelpers({
    aliases: {
      inv: ['CustomerInventory'],
      model: ['CustomerModel'],
      type: ['CustomerType'],
      sn: ['CustomerSerial']
    }
  });
  const headerResult = configured.mapCsvHeaders(['Code', 'CustomerInventory', 'CustomerModel', 'CustomerType', 'CustomerSerial']);
  const parsed = configured.validateCsvRow(['TECH-CODE', 'INV-1', 'Model 1', 'Type 1', 'SN-1'], headerResult.mapping, 2);

  assert.equal(headerResult.errors.length, 0);
  assert.equal(headerResult.mapping.inv, 1);
  assert.equal(headerResult.mapping.sn, 4);
  assert.equal(parsed.device.inv, 'INV-1');
  assert.equal(parsed.device.model, 'Model 1');
  assert.equal(parsed.device.type, 'Type 1');
  assert.equal(parsed.device.sn, 'SN-1');
});

test('CSV headers split CMDB hierarchical type/model display', () => {
  const headerResult = helpers.mapCsvHeaders(['Инвентарный номер', 'Тип / Модель', 'Серийный номер']);
  const parsed = helpers.validateCsvRow([
    '7700010000160724',
    'ТД WiFi / HPE Aruba IAP-207',
    'CNDDJSTGFT'
  ], headerResult.mapping, 2);

  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.device.inv, '7700010000160724');
  assert.equal(parsed.device.type, 'ТД WiFi');
  assert.equal(parsed.device.model, 'HPE Aruba IAP-207');
  assert.equal(parsed.device.sn, 'CNDDJSTGFT');
});

test('single-column CSV with SN header maps values to serial number', () => {
  const rows = [['SN'], ['CNDDJSTGFT']];
  const headerResult = helpers.mapSingleColumnCsv(rows);
  const parsed = helpers.validateCsvRow(rows[1], headerResult.mapping, 2);

  assert.equal(headerResult.errors.length, 0);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.device.sn, 'CNDDJSTGFT');
  assert.equal(parsed.device.inv, '');
  assert.equal(parsed.device.lookupKey, '');
});

test('single-column CSV with Russian serial header maps values to serial number', () => {
  const rows = [['Серийный номер'], ['CNDDJSTGFT']];
  const headerResult = helpers.mapSingleColumnCsv(rows);
  const parsed = helpers.validateCsvRow(rows[1], headerResult.mapping, 2);

  assert.equal(headerResult.errors.length, 0);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.device.sn, 'CNDDJSTGFT');
  assert.equal(parsed.device.inv, '');
  assert.equal(parsed.device.lookupKey, '');
});

test('single-column CSV uses injected serial alias as header', () => {
  const configured = createHtmlHelpers({ aliases: { sn: ['CustomerSerial'] } });
  const rows = [['CustomerSerial'], ['CNDDJSTGFT']];
  const headerResult = configured.mapSingleColumnCsv(rows);
  const parsed = configured.validateCsvRow(rows[1], headerResult.mapping, 2);

  assert.equal(headerResult.errors.length, 0);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.device.sn, 'CNDDJSTGFT');
  assert.equal(parsed.device.inv, '');
  assert.equal(parsed.device.lookupKey, '');
});

test('single-column CSV auto delimiter does not reject one-column input', () => {
  const delimiter = helpers.detectDelimiter('SN\nCNDDJSTGFT');

  assert.equal(delimiter.char, ';');
  assert.equal(delimiter.label, 'single-column');
});

test('single-column CSV with inventory header maps values to inventory number', () => {
  const rows = [['Инвентарный номер'], ['7700010000160724']];
  const headerResult = helpers.mapSingleColumnCsv(rows);
  const parsed = helpers.validateCsvRow(rows[1], headerResult.mapping, 2);

  assert.equal(headerResult.errors.length, 0);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.device.inv, '7700010000160724');
  assert.equal(parsed.device.sn, '');
  assert.equal(parsed.device.lookupKey, '');
});

test('single-column CSV without supported header maps first value to lookup key', () => {
  const rows = [['CNDDJSTGFT']];
  const headerResult = helpers.mapSingleColumnCsv(rows);
  const parsed = helpers.validateCsvRow(rows[0], headerResult.mapping, 1);

  assert.equal(headerResult.rows.length, 1);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.device.lookupKey, 'CNDDJSTGFT');
  assert.equal(parsed.device.inv, '');
  assert.equal(parsed.device.sn, '');
});

test('CSV headers do not split ordinary model values with slash', () => {
  const headerResult = helpers.mapCsvHeaders(['Модель']);
  const parsed = helpers.validateCsvRow(['HP / HP 1111'], headerResult.mapping, 2);

  assert.equal(parsed.device.type, '');
  assert.equal(parsed.device.model, 'HP / HP 1111');
});

test('CSV headers keep legacy group alias as type input', () => {
  const headerResult = helpers.mapCsvHeaders(['Группа модели']);
  const parsed = helpers.validateCsvRow(['HP'], headerResult.mapping, 2);

  assert.equal(headerResult.mapping.type, 0);
  assert.equal(parsed.device.type, 'HP');
});

test('CSV headers prefer explicit type over legacy group and technical type aliases', () => {
  const headerResult = helpers.mapCsvHeaders(['Группа модели', 'Тип', 'type']);
  const parsed = helpers.validateCsvRow(['Legacy', 'Primary', 'Technical'], headerResult.mapping, 2);

  assert.equal(headerResult.mapping.type, 1);
  assert.equal(parsed.device.type, 'Primary');
});

test('QR UTF-8 encoder matches TextEncoder for Russian and English text', () => {
  const text = 'ГКМ1231455 SN ABC';
  assert.deepEqual(Array.from(helpers.encodeUtf8(text)), Array.from(new TextEncoder().encode(text)));
});

test('UI invalidates stale resolve results when input state changes', () => {
  assert.match(html, /let deviceStateRevision = 0;/);
  assert.match(html, /function bumpDeviceStateRevision\(\)/);
  assert.match(html, /if \(!isCurrentDeviceStateRevision\(operationRevision\)\) return;/);
  assert.match(html, /function clearAll\(\)[\s\S]*bumpDeviceStateRevision\(\);/);
});

test('static UI exposes fallback app version badge and hides it from print', () => {
  assert.match(html, /id="appVersion"/);
  assert.match(html, /class="app-version"/);
  assert.match(html, /v<span data-app-version>0\.0\.0\.0<\/span>/);
  assert.match(html, /@media print[\s\S]*\.app-version[\s\S]*display: none !important;/);
});

test('static UI exposes default footer and hides it from print', () => {
  assert.match(html, /id="pageFooter"/);
  assert.match(html, /id="footerConfig"/);
  assert.match(html, /function applyFooterConfig\(\)/);
  assert.match(html, /Разработано Департаментом информационных технологий/);
  assert.match(html, /mailto:ritm\.all@gkm\.ru\?subject=/);
  assert.match(html, /@media print[\s\S]*\.page-footer[\s\S]*display: none !important;/);
});
