/* ========== Data Layer ========== */
const STORAGE_KEY = 'mosaic_data_v4';
const SEARCH_HISTORY_KEY = 'mosaic_search_history';
const FOLDER_COLORS = ['#6BA8A0', '#D4A574', '#C99996', '#7B9ACC', '#8BB174', '#B19CD9', '#F4A460'];
const MAX_SEARCH_HISTORY = 20;

let state = {
  materials: [],
  folders: [],
  currentView: 'all',
  currentFolderId: null,
  expandedFolders: [],
  selectedTags: [],
  searchQuery: '',
  sortMode: 'newest',
  viewMode: 'grid',
  editingMaterial: null,
  contextMaterialId: null,
  detailMaterialId: null,
  isNewMaterial: false,
  editLove: false,
  pendingBlob: null
};

function loadData() {
  /* 1. 先从本地加载，立即渲染（离线可用） */
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) {
    const data = JSON.parse(saved);
    state.materials = data.materials || [];
    state.folders = data.folders || [];
  } else {
    seedDemoData();
  }
  /* 2. 若已配置 COS，异步从云端拉取最新数据覆盖本地 */
  syncFromCloud();
}

async function syncFromCloud() {
  if (!isCosConfigured()) return;
  var cloudData = await downloadMetaDataFromCos();
  if (!cloudData) {
    /* 云端无数据：若本地有数据，首次同步上传到云端 */
    if (state.materials.length > 0 || state.folders.length > 0) {
      var ok = await uploadMetaDataToCos();
      if (ok) {
        showSyncStatus('synced');
        updateLastSyncDisplay();
      }
    }
    return;
  }
  /* 云端版本较新：覆盖本地 */
  var cloudTime = cloudData.updatedAt || 0;
  var localRaw = localStorage.getItem(STORAGE_KEY);
  var localTime = 0;
  if (localRaw) {
    try { localTime = (JSON.parse(localRaw).updatedAt) || 0; } catch (e) {}
  }
  if (cloudTime >= localTime) {
    state.materials = cloudData.materials || [];
    state.folders = cloudData.folders || [];
    /* 更新本地缓存 */
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        materials: state.materials,
        folders: state.folders,
        updatedAt: cloudTime
      }));
    } catch (e) {}
    lastSyncAt = cloudTime;
    /* 重新渲染界面 */
    renderSidebar();
    renderContent();
    renderHeroFavorites();
    updateLastSyncDisplay();
    showSyncStatus('synced');
  }
}

function updateLastSyncDisplay() {
  var el = document.getElementById('cos-last-sync');
  if (!el) return;
  if (!lastSyncAt) {
    el.textContent = '尚未同步';
    return;
  }
  var d = new Date(lastSyncAt);
  var pad = function(n) { return n < 10 ? '0' + n : n; };
  el.textContent = d.getFullYear() + '-' + pad(d.getMonth()+1) + '-' + pad(d.getDate())
    + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

function saveData() {
  /* 1. 同步保存到浏览器本地（离线缓存） */
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      materials: state.materials,
      folders: state.folders
    }));
  } catch (err) {
    console.error('保存失败:', err);
    showToast('保存失败：本地存储空间不足', 'error');
  }
  /* 2. 若已配置 COS，防抖上传到云端 */
  scheduleMetaUpload();
  renderHeroFavorites();
}

/* ========== COS Cloud Storage ========== */
const COS_CONFIG_KEY = 'mosaic_cos_config';
const THUMBNAIL_MAX_DIM = 1200;
const THUMBNAIL_QUALITY = 0.9;
const THUMBNAIL_VERSION = 2;

function loadCosConfig() {
  try {
    var saved = localStorage.getItem(COS_CONFIG_KEY);
    return saved ? JSON.parse(saved) : null;
  } catch (e) { return null; }
}

function saveCosConfigData(config) {
  localStorage.setItem(COS_CONFIG_KEY, JSON.stringify(config));
}

function isCosConfigured() {
  var c = loadCosConfig();
  return !!(c && c.secretId && c.secretKey && c.bucket && c.region);
}

function getCosClient() {
  if (typeof COS === 'undefined') return null;
  var config = loadCosConfig();
  if (!config) return null;
  try {
    return new COS({ SecretId: config.secretId, SecretKey: config.secretKey });
  } catch (e) {
    console.error('COS client init failed:', e);
    return null;
  }
}

/* 从 COS SDK 错误对象里提取可读信息（兼容多种返回结构） */
function extractCosErrorCode(err) {
  if (!err) return '';
  return err.Code || err.code || (err.error && (err.error.Code || err.error.code)) || err.statusCode || '';
}
function extractCosErrorMessage(err) {
  if (!err) return '';
  return err.Message || err.message || (err.error && (err.error.Message || err.error.message)) || '';
}
function formatCosError(err) {
  var code = extractCosErrorCode(err);
  var msg = extractCosErrorMessage(err);
  var reqId = (err && err.error && err.error.RequestId) || err.RequestId || '';
  var parts = [];
  if (code) parts.push(code);
  if (msg) parts.push(msg);
  if (reqId) parts.push('RequestId:' + reqId);
  return parts.length ? parts.join(' | ') : '未知错误';
}

function updateCosStatusIndicator() {
  var configured = isCosConfigured();
  var dot = document.getElementById('cos-status-dot');
  var statusBox = document.getElementById('cos-current-status');
  if (dot) dot.classList.toggle('configured', configured);
  if (statusBox) {
    var indicator = statusBox.querySelector('.cos-status-indicator');
    var text = statusBox.querySelector('.cos-status-text');
    if (indicator) indicator.classList.toggle('configured', configured);
    if (text) {
      if (configured) {
        var cfg = loadCosConfig();
        text.textContent = '已配置 — ' + (cfg.bucket || '') + ' · ' + (cfg.region || '');
        text.style.color = '#44C97A';
      } else {
        text.textContent = '未配置（图片将存到浏览器本地）';
        text.style.color = 'var(--text-secondary)';
      }
    }
  }
}

function openCosSettings() {
  var config = loadCosConfig() || {};
  document.getElementById('cos-secret-id').value = config.secretId || '';
  document.getElementById('cos-secret-key').value = config.secretKey || '';
  document.getElementById('cos-bucket').value = config.bucket || '';
  document.getElementById('cos-region').value = config.region || '';
  updateCosStatusIndicator();
  updateLastSyncDisplay();
  document.getElementById('cos-settings-modal').classList.add('show');
}

function closeCosSettings() {
  document.getElementById('cos-settings-modal').classList.remove('show');
}

function saveCosSettings() {
  var config = {
    secretId: document.getElementById('cos-secret-id').value.trim(),
    secretKey: document.getElementById('cos-secret-key').value.trim(),
    bucket: document.getElementById('cos-bucket').value.trim(),
    region: document.getElementById('cos-region').value.trim()
  };
  if (config.secretId || config.secretKey || config.bucket || config.region) {
    if (!config.secretId || !config.secretKey || !config.bucket || !config.region) {
      showToast('请填写完整配置（四项均为必填）', 'error');
      return;
    }
  }
  if (config.secretId || config.bucket) {
    saveCosConfigData(config);
    showToast(isCosConfigured() ? '云存储配置已保存' : '配置已清除', 'success');
  } else {
    localStorage.removeItem(COS_CONFIG_KEY);
    showToast('云存储配置已清除', 'success');
  }
  updateCosStatusIndicator();
  closeCosSettings();
  /* 配置变更后立即触发一次云端同步，并重新校验文件是否存在 */
  if (isCosConfigured()) {
    syncFromCloud().then(function() { return verifyMaterialExists(); }).then(rerenderAll);
  }
}

async function testCosConnection() {
  var secretId = document.getElementById('cos-secret-id').value.trim();
  var secretKey = document.getElementById('cos-secret-key').value.trim();
  var bucket = document.getElementById('cos-bucket').value.trim();
  var region = document.getElementById('cos-region').value.trim();

  if (!secretId || !secretKey || !bucket || !region) {
    showToast('请先填写完整配置', 'error');
    return;
  }
  if (typeof COS === 'undefined') {
    showToast('COS SDK 未加载，请检查网络', 'error');
    return;
  }

  var btn = document.getElementById('cos-test-btn');
  var originalText = btn.textContent;
  btn.textContent = '测试中…';
  btn.disabled = true;

  var testCos = new COS({ SecretId: secretId, SecretKey: secretKey });

  try {
    // 先试 headBucket：快速、无读写副作用
    await testCos.headBucket({ Bucket: bucket, Region: region });
    showToast('连接成功！存储桶可访问', 'success');
  } catch (err1) {
    console.error('COS headBucket test failed:', err1);
    var code1 = extractCosErrorCode(err1);

    // 若 headBucket 因策略限制被拒，改用「写→删」一个极小测试文件来验证真实权限
    if (code1 === 'AccessDenied' || code1 === 'Forbidden' || code1 === 403) {
      try {
        var testKey = 'mosaic/_connection_test_' + Date.now() + '.txt';
        await testCos.putObject({
          Bucket: bucket,
          Region: region,
          Key: testKey,
          Body: 'connection test',
          ContentType: 'text/plain'
        });
        await testCos.deleteObject({ Bucket: bucket, Region: region, Key: testKey });
        showToast('连接成功！读写删权限正常（HeadBucket 被策略限制）', 'success');
      } catch (err2) {
        console.error('COS functional test failed:', err2);
        showToast('连接失败：' + formatCosError(err2), 'error');
      }
    } else {
      showToast('连接失败：' + formatCosError(err1), 'error');
    }
  } finally {
    btn.textContent = originalText;
    btn.disabled = false;
  }
}

async function getImageHash(blob) {
  try {
    var buffer = await blob.arrayBuffer();
    var hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
    var hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.slice(0, 10).map(function(b) { return b.toString(16).padStart(2, '0'); }).join('');
  } catch (e) {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
}

/* --- 客户端生成缩略图（省流量核心：网格/列表只加载小图） --- */
function generateThumbnail(blob, maxDim, quality) {
  return new Promise(function(resolve, reject) {
    maxDim = maxDim || THUMBNAIL_MAX_DIM;
    quality = typeof quality === 'number' ? quality : THUMBNAIL_QUALITY;
    var url = URL.createObjectURL(blob);
    var img = new Image();
    img.onload = function() {
      var nW = img.naturalWidth || maxDim;
      var nH = img.naturalHeight || maxDim;
      var scale = Math.min(1, maxDim / Math.max(nW, nH));
      var tw = Math.max(1, Math.round(nW * scale));
      var th = Math.max(1, Math.round(nH * scale));
      try {
        var canvas = document.createElement('canvas');
        canvas.width = tw;
        canvas.height = th;
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';            // 透明 PNG 截图填充白底，避免黑块
        ctx.fillRect(0, 0, tw, th);
        ctx.drawImage(img, 0, 0, tw, th);
        canvas.toBlob(function(thumbBlob) {
          URL.revokeObjectURL(url);
          if (thumbBlob) resolve(thumbBlob);
          else reject(new Error('toBlob 返回空'));
        }, 'image/jpeg', quality);
      } catch (e) {
        URL.revokeObjectURL(url);
        reject(e);
      }
    };
    img.onerror = function() {
      URL.revokeObjectURL(url);
      reject(new Error('图片解码失败'));
    };
    img.src = url;
  });
}

async function uploadImageToCos(blob) {
  var config = loadCosConfig();
  if (!config) return null;
  var cos = getCosClient();
  if (!cos) return null;

  var hash = await getImageHash(blob);
  var ext = (blob.type && blob.type.split('/')[1]) || 'png';
  if (ext === 'jpeg') ext = 'jpg';
  var baseUrl = 'https://' + config.bucket + '.cos.' + config.region + '.myqcloud.com/';
  var key = 'mosaic/' + hash + '.' + ext;
  var thumbKey = 'mosaic/thumb_v' + THUMBNAIL_VERSION + '_' + hash + '.jpg';

  var result = { url: baseUrl + key, thumb: baseUrl + thumbKey };

  var originalExists = false;
  try {
    originalExists = !!(await cos.headObject({ Bucket: config.bucket, Region: config.region, Key: key }));
  } catch (e) {}

  if (!originalExists) {
    try {
      await cos.putObject({
        Bucket: config.bucket,
        Region: config.region,
        Key: key,
        Body: blob,
        StorageClass: 'STANDARD_IA'            // 原图访问频率低，低频存储更省钱
      });
    } catch (err) {
      console.error('COS 原图上传失败:', err);
      return null;
    }
  }

  // 同一原图可能已在旧版本上传，但新版高清缩略图尚不存在。
  try {
    if (await cos.headObject({ Bucket: config.bucket, Region: config.region, Key: thumbKey })) return result;
  } catch (e) {}

  // 生成并上传缩略图（访问频繁，用标准存储，避免低频取回费）
  try {
    var thumbBlob = await generateThumbnail(blob, THUMBNAIL_MAX_DIM, THUMBNAIL_QUALITY);
    if (thumbBlob) {
      await cos.putObject({
        Bucket: config.bucket,
        Region: config.region,
        Key: thumbKey,
        Body: thumbBlob,
        ContentType: 'image/jpeg'
      });
    }
  } catch (e) {
    console.warn('缩略图上传失败，将回退到原图:', e);
  }

  return result;
}

/* 从 COS 原图重建高清缩略图。使用新版 key，避免浏览器/CDN 继续命中旧的 400px 缓存。 */
function getHighResThumbKey(originalUrl) {
  var originalKey = cosKeyFromUrl(originalUrl);
  if (!originalKey) return '';
  var slash = originalKey.lastIndexOf('/');
  var dir = slash >= 0 ? originalKey.slice(0, slash + 1) : '';
  var filename = slash >= 0 ? originalKey.slice(slash + 1) : originalKey;
  var stem = filename.replace(/\.[^.]+$/, '');
  return dir + 'thumb_v' + THUMBNAIL_VERSION + '_' + stem + '.jpg';
}

function cosObjectBodyToBlob(body, contentType) {
  if (body instanceof Blob) return body;
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    return new Blob([body], { type: contentType || 'image/jpeg' });
  }
  return new Blob([body], { type: contentType || 'image/jpeg' });
}

async function rebuildExistingThumbnails() {
  if (!isCosConfigured()) {
    showToast('请先保存完整的云存储配置', 'error');
    return;
  }
  var cos = getCosClient();
  var config = loadCosConfig();
  if (!cos || !config) {
    showToast('COS 客户端初始化失败，请检查配置', 'error');
    return;
  }

  var referencesByUrl = new Map();
  function addReference(url, owner, image) {
    if (!url || !cosKeyFromUrl(url) || url.indexOf('data:') === 0) return;
    if (!referencesByUrl.has(url)) referencesByUrl.set(url, []);
    referencesByUrl.get(url).push({ owner: owner, image: image || null });
  }
  state.materials.forEach(function(material) {
    if (getMaterialKind(material) !== 'image') return;
    if (material.images && material.images.length) {
      material.images.forEach(function(image) { addReference(image.url, material, image); });
    } else {
      addReference(getMaterialUrl(material), material, null);
    }
  });

  var entries = Array.from(referencesByUrl.entries());
  if (!entries.length) {
    showToast('没有可重建的云端图片', 'info');
    return;
  }

  var btn = document.getElementById('cos-rebuild-thumbs-btn');
  var originalText = btn ? btn.textContent : '';
  if (btn) btn.disabled = true;
  var completed = 0;
  var failed = 0;
  var baseUrl = 'https://' + config.bucket + '.cos.' + config.region + '.myqcloud.com/';

  for (var i = 0; i < entries.length; i++) {
    var originalUrl = entries[i][0];
    var refs = entries[i][1];
    if (btn) btn.textContent = '重建中 ' + (i + 1) + '/' + entries.length;
    try {
      var originalKey = cosKeyFromUrl(originalUrl);
      var thumbKey = getHighResThumbKey(originalUrl);
      if (!originalKey || !thumbKey) throw new Error('无法识别云端图片地址');
      var response = await cos.getObject({
        Bucket: config.bucket,
        Region: config.region,
        Key: originalKey,
        DataType: 'blob'
      });
      var originalBlob = cosObjectBodyToBlob(response.Body, response.headers && response.headers['content-type']);
      var thumbBlob = await generateThumbnail(originalBlob, THUMBNAIL_MAX_DIM, THUMBNAIL_QUALITY);
      await cos.putObject({
        Bucket: config.bucket,
        Region: config.region,
        Key: thumbKey,
        Body: thumbBlob,
        ContentType: 'image/jpeg'
      });
      var newThumbUrl = baseUrl + thumbKey;
      refs.forEach(function(ref) {
        if (ref.image) ref.image.thumb = newThumbUrl;
        else ref.owner.thumb = newThumbUrl;
      });
      completed++;
    } catch (err) {
      failed++;
      console.error('重建缩略图失败:', originalUrl, err);
    }
  }

  state.materials.forEach(function(material) {
    if (material.images && material.images.length) {
      material.thumb = material.images[0].thumb || null;
    }
  });
  if (completed) {
    saveData();
    rerenderAll();
  }
  if (btn) {
    btn.disabled = false;
    btn.textContent = originalText;
  }
  showToast(
    failed ? '已更新 ' + completed + ' 张，' + failed + ' 张失败，可稍后重试' : '已重建 ' + completed + ' 张高清缩略图',
    failed ? 'error' : 'success'
  );
}

/* 通用文件上传（视频 / PDF / 文档等）：仅上传原文件，不生成图片缩略图。
   大文件（视频）用 uploadFile 自动分片；失败时回退到 putObject。 */
async function uploadFileToCos(blob, ext, mime) {
  var config = loadCosConfig();
  if (!config) return null;
  var cos = getCosClient();
  if (!cos) return null;

  var hash = await getImageHash(blob);
  var baseUrl = 'https://' + config.bucket + '.cos.' + config.region + '.myqcloud.com/';
  var key = 'mosaic/' + hash + '.' + ext;
  var result = { url: baseUrl + key };

  function extractError(err) {
    return formatCosError(err).slice(0, 200);
  }

  async function doPut() {
    return await cos.putObject({
      Bucket: config.bucket,
      Region: config.region,
      Key: key,
      Body: blob,
      ContentType: mime || (blob.type || 'application/octet-stream')
    });
  }

  try {
    if (typeof cos.uploadFile === 'function') {
      await cos.uploadFile({
        Bucket: config.bucket,
        Region: config.region,
        Key: key,
        Body: blob,
        SliceSize: 1024 * 1024,  // 1MB 分片，降低单片超时概率
        ContentType: mime || (blob.type || 'application/octet-stream')
      });
    } else {
      await doPut();
    }
    return result;
  } catch (err1) {
    console.error('COS uploadFile 失败，尝试 putObject:', err1);
    try {
      await doPut();
      return result;
    } catch (err2) {
      console.error('COS putObject 也失败:', err2);
      var msg = extractError(err2) || extractError(err1) || '未知错误';
      alert('文件上传失败：' + msg + '\n\n请把这段提示发给我，方便定位。');
      return { error: msg };
    }
  }
}

/* --- 元数据云同步（素材列表、最爱、标签、文件夹） --- */
const META_DATA_KEY = 'mosaic/mosaic-data.json';
let metaSyncTimer = null;
let lastSyncAt = null;

function getMetaPayload() {
  return {
    version: 1,
    updatedAt: Date.now(),
    materials: state.materials,
    folders: state.folders
  };
}

async function uploadMetaDataToCos() {
  if (!isCosConfigured()) return false;
  var cos = getCosClient();
  if (!cos) return false;
  var config = loadCosConfig();
  var payload = getMetaPayload();
  try {
    await cos.putObject({
      Bucket: config.bucket,
      Region: config.region,
      Key: META_DATA_KEY,
      Body: JSON.stringify(payload),
      ContentType: 'application/json'
    });
    lastSyncAt = payload.updatedAt;
    return true;
  } catch (err) {
    console.error('元数据上传失败:', err);
    return false;
  }
}

async function downloadMetaDataFromCos() {
  if (!isCosConfigured()) return null;
  var cos = getCosClient();
  if (!cos) return null;
  var config = loadCosConfig();
  try {
    var data = await cos.getObject({
      Bucket: config.bucket,
      Region: config.region,
      Key: META_DATA_KEY,
      DataType: 'text'
    });
    if (data && data.Body) {
      var text = typeof data.Body === 'string' ? data.Body : new TextDecoder().decode(data.Body);
      var parsed = JSON.parse(text);
      if (parsed && Array.isArray(parsed.materials)) {
        return parsed;
      }
    }
    return null;
  } catch (err) {
    /* 404 = 文件不存在，属正常情况（首次使用） */
    if (err && (err.statusCode === 404 || (err.error && err.error.Code === 'NoSuchKey'))) {
      return null;
    }
    console.error('元数据下载失败:', err);
    return null;
  }
}

/* 防抖上传：避免连续保存时频繁请求 */
function scheduleMetaUpload() {
  if (!isCosConfigured()) return;
  if (metaSyncTimer) clearTimeout(metaSyncTimer);
  showSyncStatus('syncing');
  metaSyncTimer = setTimeout(async function() {
    metaSyncTimer = null;
    var ok = await uploadMetaDataToCos();
    showSyncStatus(ok ? 'synced' : 'error');
  }, 1500);
}

/* 同步状态 UI 提示 */
function showSyncStatus(status) {
  var el = document.getElementById('sync-status');
  if (!el) return;
  if (status === 'syncing') {
    el.textContent = '同步中…';
    el.className = 'sync-status syncing';
    el.style.display = 'inline-flex';
  } else if (status === 'synced') {
    el.textContent = '已同步到云端';
    el.className = 'sync-status synced';
    el.style.display = 'inline-flex';
    setTimeout(function() { el.style.display = 'none'; }, 2000);
  } else if (status === 'error') {
    el.textContent = '同步失败';
    el.className = 'sync-status error';
    el.style.display = 'inline-flex';
    setTimeout(function() { el.style.display = 'none'; }, 3000);
  }
}


/* ========== Search History ========== */
function loadSearchHistory() {
  try {
    var saved = localStorage.getItem(SEARCH_HISTORY_KEY);
    return saved ? JSON.parse(saved) : [];
  } catch (e) { return []; }
}

function saveSearchHistory(history) {
  try {
    localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(history));
  } catch (e) { console.error('搜索历史保存失败:', e); }
}

function addToSearchHistory(term) {
  term = term.trim();
  if (!term) return;
  var history = loadSearchHistory();
  /* 去重：移除已有的相同词条 */
  history = history.filter(function(h) { return h.toLowerCase() !== term.toLowerCase(); });
  history.unshift(term);
  if (history.length > MAX_SEARCH_HISTORY) history = history.slice(0, MAX_SEARCH_HISTORY);
  saveSearchHistory(history);
}

function clearSearchHistory(e) {
  if (e) e.stopPropagation();
  saveSearchHistory([]);
  renderSearchHistoryList();
  showToast('已清除所有搜索历史');
}

function renderSearchHistoryList() {
  var listEl = document.getElementById('search-history-list');
  if (!listEl) return;
  var history = loadSearchHistory();
  if (history.length === 0) {
    listEl.innerHTML = '<div class="search-history-empty">暂无搜索历史</div>';
    return;
  }
  listEl.innerHTML = '';
  history.forEach(function(term) {
    var item = document.createElement('div');
    item.className = 'search-history-item';
    item.innerHTML =
      '<svg width="13" height="13" viewBox="0 0 16 16" fill="none">' +
        '<circle cx="7" cy="7" r="5" stroke="currentColor" stroke-width="1.5"/>' +
        '<path d="M11 11L14 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>' +
      '</svg>' +
      '<span>' + escapeHtml(term) + '</span>';
    item.onmousedown = function(ev) {
      /* 阻止 input blur，以便 mousedown 先执行 */
      ev.preventDefault();
      searchFromHistory(term);
    };
    listEl.appendChild(item);
  });
}

function showSearchHistory() {
  renderSearchHistoryList();
  var dropdown = document.getElementById('search-history-dropdown');
  if (dropdown) dropdown.classList.add('show');
}

function hideSearchHistoryDelayed() {
  /* 延迟关闭以便点击下拉项 */
  setTimeout(function() {
    var dropdown = document.getElementById('search-history-dropdown');
    if (dropdown) dropdown.classList.remove('show');
  }, 200);
}

function hideSearchHistory() {
  var dropdown = document.getElementById('search-history-dropdown');
  if (dropdown) dropdown.classList.remove('show');
}

function searchFromHistory(term) {
  var input = document.getElementById('search-input');
  if (input) input.value = term;
  performSearch();
}

function handleSearchKeydown(e) {
  if (e.key === 'Enter') {
    e.preventDefault();
    performSearch();
  } else if (e.key === 'Escape') {
    hideSearchHistory();
    e.target.blur();
  }
}

function performSearch() {
  var input = document.getElementById('search-input');
  if (!input) return;
  var value = input.value.trim();
  
  if (value) {
    /* 保存到搜索历史 */
    addToSearchHistory(value);
    state.searchQuery = value.toLowerCase();
  } else {
    state.searchQuery = '';
  }
  
  hideSearchHistory();
  
  /* 渲染结果 */
  renderContent();
  
  /* 自动跳转到第二页（素材页） */
  var heroEl = document.getElementById('hero');
  if (heroEl) {
    var heroH = heroEl.offsetHeight;
    var scrollY = window.pageYOffset || document.documentElement.scrollTop;
    /* 如果当前在第一页（hero），自动跳到第二页 */
    if (scrollY < heroH - 5) {
      snapToPage(heroH);
    }
  }
}

function seedDemoData() {
  const demoFolders = [
    { id: 'f1', name: '品牌包装', color: '#6BA8A0', parentId: null },
    { id: 'f2', name: '海报排版', color: '#D4A574', parentId: null },
    { id: 'f3', name: '字体与文字', color: '#C99996', parentId: null },
    { id: 'f4', name: '插画创意', color: '#7B9ACC', parentId: null },
    { id: 'f5', name: '视觉实验', color: '#8BB174', parentId: null }
  ];
  state.folders = demoFolders;

  const demoImages = [
    { src: 'assets/demo/01_coffee-mockup.png', tags: ['品牌', '包装', '配色'], desc: '咖啡品牌全案，蓝绿渐变系统很舒服', folder: 'f1' },
    { src: 'assets/demo/02_hengtang-packaging.png', tags: ['包装', '字体', '食品'], desc: '亨棠食品包装系列，暖色系搭配有质感', folder: 'f1' },
    { src: 'assets/demo/03_tokyo-theatre-poster.png', tags: ['海报', '排版', '动态'], desc: '东京都立剧场海报，粉色笔触很有张力', folder: 'f2' },
    { src: 'assets/demo/04_typography-clock.png', tags: ['字体', '趣味', '排版'], desc: '精神困鼠时钟，文字排版玩得很有趣', folder: 'f3' },
    { src: 'assets/demo/05_dog-laptop-poster.png', tags: ['海报', '趣味', 'web设计'], desc: '设计师不一定非要...但狗可以，俄语海报', folder: 'f2' },
    { src: 'assets/demo/06_cattle-farm.png', tags: ['插画', '创意', '摄影'], desc: 'CATTLE FARM 粉色牛形像素化处理', folder: 'f4' },
    { src: 'assets/demo/07_nice-list-cup.png', tags: ['字体', '色彩', '摄影'], desc: 'NICE LIST 杯子，荧光绿+撞色很抢眼', folder: 'f5' },
    { src: 'assets/demo/08_construct-items.png', tags: ['信息图', '排版', '3d'], desc: '直播购物物品热力图可视化，构图独特', folder: 'f5' },
    { src: 'assets/demo/09_traffic-cone-poster.png', tags: ['海报', '版式', '摄影'], desc: 'Traffic ice cream cones，粉框分割版式', folder: 'f2' },
    { src: 'assets/demo/10_inaward-red-poster.png', tags: ['海报', '赛事', '动态'], desc: 'InAward 小红书设计大赛 2024，纸带动效', folder: 'f2' }
  ];

  const demoMaterials = [];
  for (let i = 0; i < demoImages.length; i++) {
    demoMaterials.push({
      id: 'm' + Date.now() + '_' + i,
      image: demoImages[i].src,
      tags: demoImages[i].tags,
      description: demoImages[i].desc,
      folderId: demoImages[i].folder,
      favorite: true,
      annotations: [],
      createdAt: new Date(Date.now() - i * 3600000 * ((i % 7) + 1)).toISOString()
    });
  }
  state.materials = demoMaterials;
  saveData();
}

/* ========== Utility ========== */
function uid() { return 'id_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7); }

function blobToDataURL(blob) {
  return new Promise(function(resolve) {
    var reader = new FileReader();
    reader.onload = function(e) { resolve(e.target.result); };
    reader.readAsDataURL(blob);
  });
}

function formatDate(iso) {
  const d = new Date(iso);
  const now = new Date();
  const diff = (now - d) / 1000;
  if (diff < 60) return '刚刚';
  if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
  if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
  if (diff < 604800) return Math.floor(diff / 86400) + ' 天前';
  return (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

function showToast(msg, type) {
  const toast = document.createElement('div');
  toast.className = 'toast ' + (type || '');
  toast.textContent = msg;
  document.getElementById('toast-container').appendChild(toast);
  setTimeout(function() {
    toast.style.opacity = '0';
    toast.style.transition = '0.3s';
    setTimeout(function() { toast.remove(); }, 300);
  }, 2500);
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str || '';
  return div.innerHTML;
}

/* ========== 多格式素材支持（图片 / 视频 / PDF / 其他） ========== */
function getMaterialKind(m) {
  if (m && m.kind) return m.kind;
  return 'image';                 // 旧数据、demo 默认按图片处理
}
function getMaterialUrl(m) {
  if (!m) return '';
  return m.url || m.image || '';
}
function getExtFromMaterial(m) {
  if (m && m.ext) return m.ext;
  var u = getMaterialUrl(m) || '';
  var mm = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(u);
  if (mm) return mm[1].toLowerCase();
  return getMaterialKind(m) === 'image' ? 'jpg' : 'file';
}
function getKindFromFile(file) {
  var name = (file && file.name ? file.name : '').toLowerCase();
  var type = (file && file.type) || '';
  if (type.indexOf('image/') === 0 || /\.(png|jpe?g|gif|webp|bmp|svg)$/.test(name)) return 'image';
  if (type.indexOf('video/') === 0 || /\.(mp4|webm|mov|m4v|ogv)$/.test(name)) return 'video';
  if (type === 'application/pdf' || name.lastIndexOf('.pdf') === name.length - 4) return 'pdf';
  return 'other';
}
function getExtFromFile(file) {
  var name = (file && file.name ? file.name : '') || '';
  var mm = /\.([a-z0-9]+)$/i.exec(name);
  if (mm) return mm[1].toLowerCase();
  var type = (file && file.type) || '';
  if (type) {
    var p = type.split('/');
    if (p[1]) return p[1].replace('+xml', '').replace('jpeg', 'jpg');
  }
  return 'file';
}
function stripExt(name) {
  var i = (name || '').lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : (name || '');
}
function formatFileSize(bytes) {
  if (bytes === null || bytes === undefined || isNaN(bytes)) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + ' MB';
  return (bytes / 1073741824).toFixed(2) + ' GB';
}
function filePreviewIcon(kind) {
  if (kind === 'video') {
    return '<svg width="40" height="40" viewBox="0 0 48 48" fill="none">' +
      '<circle cx="24" cy="24" r="22" stroke="currentColor" stroke-width="2"/>' +
      '<path d="M20 15L34 24L20 33V15Z" fill="currentColor"/></svg>';
  }
  if (kind === 'pdf') {
    return '<svg width="34" height="42" viewBox="0 0 34 42" fill="none">' +
      '<path d="M6 2H22L30 10V40H6V2Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>' +
      '<path d="M22 2V10H30" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>' +
      '<text x="17" y="30" font-size="9" font-weight="700" text-anchor="middle" fill="currentColor" font-family="sans-serif">PDF</text></svg>';
  }
  return '<svg width="34" height="42" viewBox="0 0 34 42" fill="none">' +
    '<path d="M6 2H22L30 10V40H6V2Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>' +
    '<path d="M22 2V10H30" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>' +
    '<path d="M11 18H23M11 24H23M11 30H19" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
}
function filePreviewHtml(m, mode) {
  mode = mode || 'icon';
  var kind = getMaterialKind(m);
  var url = getMaterialUrl(m);
  if (kind === 'image') {
    return '<img src="' + (m.thumb || url) + '" data-fallback="' + url + '" alt="" loading="lazy" onerror="if(this.dataset.fallback){this.src=this.dataset.fallback;this.removeAttribute(\'data-fallback\');}">';
  }
  if (mode === 'inline') {
    if (kind === 'video') {
      return '<video class="file-preview-video" src="' + url + '" preload="metadata" muted autoplay loop playsinline disablePictureInPicture style="pointer-events:none"></video>';
    }
    if (kind === 'pdf') {
      var ext = getExtFromMaterial(m);
      return '<div class="file-preview-preview file-preview-pdf-placeholder" data-pdf-url="' + url + '" data-material-id="' + m.id + '" style="pointer-events:none">' +
               '<div class="file-preview kind-pdf" style="--fc:#E0524D;pointer-events:none">' +
                 '<div class="file-preview-icon">' + filePreviewIcon('pdf') + '</div>' +
                 '<div class="file-preview-ext">' + (ext ? ext.toUpperCase() : 'PDF') + '</div>' +
               '</div>' +
             '</div>';
    }
  }
  var ext = getExtFromMaterial(m);
  var accent = kind === 'video' ? '#4A90D9' : kind === 'pdf' ? '#E0524D' : '#8A8A8A';
  return '<div class="file-preview kind-' + kind + '" style="--fc:' + accent + '">' +
    '<div class="file-preview-icon">' + filePreviewIcon(kind) + '</div>' +
    '<div class="file-preview-ext">' + (ext ? ext.toUpperCase() : 'FILE') + '</div>' +
  '</div>';
}

/* 网格视图中「其他文件」的横向信息卡片：左图标 + 右详情 */
function fileInfoCardHtml(m) {
  var ext = getExtFromMaterial(m);
  var name = m.name || '未命名文件';
  var size = formatFileSize(m.size);
  var date = formatDate(m.createdAt);
  return '<div class="file-card file-card-other" style="--fc:#8A8A8A">' +
    '<div class="file-card-icon">' + filePreviewIcon('other') + '</div>' +
    '<div class="file-card-info">' +
      '<div class="file-card-name" title="' + escapeHtml(name) + '">' + escapeHtml(name) + '</div>' +
      '<div class="file-card-meta">' +
        '<span class="file-card-type">' + (ext ? ext.toUpperCase() : 'FILE') + '</span>' +
        (size ? '<span class="file-card-size">' + size + '</span>' : '') +
      '</div>' +
      '<div class="file-card-date">存入于 ' + date + '</div>' +
    '</div>' +
  '</div>';
}

/* 将卡片/列表里的 PDF 占位替换为 pdf.js 渲染的第一页 Canvas（绕开 COS Content-Disposition，避免 iframe 黑屏） */
function renderInlinePreviews() {
  var placeholders = document.querySelectorAll('.file-preview-pdf-placeholder');
  if (!placeholders.length) return;
  placeholders.forEach(function(el) {
    var url = el.dataset.pdfUrl;
    var mid = el.dataset.materialId;
    if (!url) return;
    var m = state.materials.find(function(x) { return x.id === mid; });
    if (m && m._pdfThumbUrl) {
      el.innerHTML = '<img class="file-preview-preview" src="' + m._pdfThumbUrl + '" alt="" loading="lazy" style="pointer-events:none">';
      return;
    }
    renderPdfFirstPage(url, function(thumbUrl) {
      if (m) m._pdfThumbUrl = thumbUrl;
      el.innerHTML = '<img class="file-preview-preview" src="' + thumbUrl + '" alt="" loading="lazy" style="pointer-events:none">';
    }, function() {
      // 渲染失败保留 PDF 图标占位
    });
  });
}

/* 用 pdf.js 把 PDF 第一页渲染成 DataURL 缩略图（fallback: 原图标） */
function renderPdfFirstPage(url, onSuccess, onError) {
  if (typeof pdfjsLib === 'undefined') {
    if (onError) onError('pdf.js not loaded');
    return;
  }
  var loadingTask = pdfjsLib.getDocument(url);
  loadingTask.promise.then(function(pdf) {
    return pdf.getPage(1);
  }).then(function(page) {
    var scale = 1.0;
    var viewport = page.getViewport({ scale: scale });
    var canvas = document.createElement('canvas');
    var ctx = canvas.getContext('2d');
    // 限制最大边，避免移动端/大图过卡
    var maxSide = 800;
    if (viewport.width > maxSide || viewport.height > maxSide) {
      scale = maxSide / Math.max(viewport.width, viewport.height);
      viewport = page.getViewport({ scale: scale });
    }
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    return page.render({ canvasContext: ctx, viewport: viewport }).promise.then(function() {
      return canvas.toDataURL('image/jpeg', 0.92);
    });
  }).then(function(dataUrl) {
    if (onSuccess) onSuccess(dataUrl);
  }).catch(function(err) {
    console.error('PDF 缩略图渲染失败:', url, err);
    if (onError) onError(err);
  });
}

/* ========== Sidebar Rendering ========== */
function renderSidebar() {
  var dm = displayableMaterials();
  document.getElementById('count-all').textContent = dm.length;
  document.getElementById('count-recent').textContent = dm.filter(function(m) {
    return (new Date() - new Date(m.createdAt)) / 1000 < 86400 * 7;
  }).length;
  document.getElementById('count-uncat').textContent = dm.filter(function(m) { return m.folderId == null; }).length;

  var folderList = document.getElementById('folder-list');
  folderList.innerHTML = '';
  var chevronSvg = '<svg width="10" height="10" viewBox="0 0 12 12" fill="none">' +
    '<path d="M4 2L8 6L4 10" stroke="#999" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var deleteSvg = '<svg width="12" height="12" viewBox="0 0 12 12" fill="none">' +
    '<path d="M3 3L9 9M9 3L3 9" stroke="#999" stroke-width="1.5" stroke-linecap="round"/></svg>';

  getTopFolders().forEach(function(folder) {
    var children = getChildFolders(folder.id);
    var expanded = isFolderExpanded(folder.id);
    var count = folderMaterialCount(folder.id, true);

    var item = document.createElement('div');
    item.className = 'folder-item' + (state.currentFolderId === folder.id ? ' active' : '');
    item.onclick = function() { selectFolder(folder.id, item); };
    var editSvg = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none">' +
      '<path d="M11.5 2.5L13.5 4.5L5.5 12.5H3.5V10.5L11.5 2.5Z" stroke="#999" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    item.innerHTML =
      '<div class="folder-toggle' + (expanded ? ' expanded' : '') + '" ' +
        'onclick="toggleFolderExpand(\'' + folder.id + '\', event)" title="展开/收起子文件夹">' + chevronSvg + '</div>' +
      '<div class="folder-edit-trigger" onclick="event.stopPropagation(); startEditFolder(\'' + folder.id + '\')">' +
        '<div class="folder-dot" style="background: ' + (folder.color || '#C8C8C8') + '"></div>' +
        '<div class="folder-edit-icon">' + editSvg + '</div>' +
      '</div>' +
      '<span class="folder-name">' + escapeHtml(folder.name) + '</span>' +
      '<div class="folder-add-sub" onclick="event.stopPropagation(); startCreateSubfolder(\'' + folder.id + '\')" title="新建子文件夹">' +
        '<svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M6 2V10M2 6H10" stroke="#999" stroke-width="1.5" stroke-linecap="round"/></svg>' +
      '</div>' +
      '<span class="folder-count">' + count + '</span>' +
      '<div class="folder-delete" onclick="event.stopPropagation(); deleteFolder(\'' + folder.id + '\')">' + deleteSvg + '</div>';
    folderList.appendChild(item);

    if (expanded) {
      var childWrap = document.createElement('div');
      childWrap.className = 'folder-children';
      childWrap.dataset.parent = folder.id;
      children.forEach(function(child) {
        var cCount = folderMaterialCount(child.id, false);
        var cItem = document.createElement('div');
        cItem.className = 'folder-item folder-subitem' + (state.currentFolderId === child.id ? ' active' : '');
        cItem.onclick = function() { selectFolder(child.id, cItem); };
        cItem.innerHTML =
          '<div class="folder-edit-trigger" onclick="event.stopPropagation(); startEditFolder(\'' + child.id + '\')">' +
            '<div class="folder-dot" style="background: ' + (child.color || '#C8C8C8') + '"></div>' +
            '<div class="folder-edit-icon">' + editSvg + '</div>' +
          '</div>' +
          '<span class="folder-name">' + escapeHtml(child.name) + '</span>' +
          '<span class="folder-count">' + cCount + '</span>' +
          '<div class="folder-delete" onclick="event.stopPropagation(); deleteFolder(\'' + child.id + '\')">' + deleteSvg + '</div>';
        childWrap.appendChild(cItem);
      });
      folderList.appendChild(childWrap);
    }
  });

  var tagList = document.getElementById('tag-list');
  var tagCounts = {};
  dm.forEach(function(m) {
    (m.tags || []).forEach(function(t) {
      tagCounts[t] = (tagCounts[t] || 0) + 1;
    });
  });
  var sortedTags = Object.entries(tagCounts).sort(function(a, b) { return b[1] - a[1]; }).slice(0, 10);
  tagList.innerHTML = '';
  sortedTags.forEach(function(entry) {
    var tag = entry[0];
    var chip = document.createElement('div');
    chip.className = 'tag-chip-sidebar' + (state.selectedTags.indexOf(tag) > -1 ? ' active' : '');
    chip.textContent = tag;
    chip.onclick = function() { toggleTagFilter(tag); };
    tagList.appendChild(chip);
  });
}

/* ========== View Switching ========== */

/* 返回导航按钮：筛选/搜索时显示，点击后回到上一状态 */
function updateBackNavButton() {
  var btn = document.getElementById('back-nav-btn');
  if (!btn) return;
  /* 有搜索关键词、或在全部素材/文件夹视图、或有标签筛选 → 显示 */
  var show = !!(state.searchQuery || state.currentView === 'all' || state.currentView === 'folder' || state.selectedTags.length > 0);
  btn.classList.toggle('visible', show);
}

function goBackFromFilter() {
  var hasFilter = !!(state.searchQuery || state.currentView === 'folder' || state.selectedTags.length > 0);
  if (!hasFilter) return; // 已在全部素材且无筛选，点击返回无操作

  if (state.searchQuery) {
    /* 搜索结果页：清除搜索，恢复到搜索前的视图 */
    state.searchQuery = '';
    document.getElementById('search-input').value = '';
    hideSearchHistory();
  }
  /* 文件夹/标签筛选页：回到全部素材 */
  if (state.currentView === 'folder') {
    state.currentView = 'all';
    state.currentFolderId = null;
    state.selectedTags = [];
    document.querySelectorAll('.nav-item').forEach(function(n) { n.classList.remove('active'); });
    document.querySelectorAll('.folder-item').forEach(function(f) { f.classList.remove('active'); });
    var allNav = document.querySelector('.nav-item[data-view="all"]');
    if (allNav) allNav.classList.add('active');
  } else if (state.selectedTags.length > 0) {
    state.selectedTags = [];
  }
  renderSidebar();
  renderContent();
  updateBackNavButton();
}
function switchView(el, view) {
  document.querySelectorAll('.nav-item').forEach(function(n) { n.classList.remove('active'); });
  el.classList.add('active');
  state.currentView = view;
  state.currentFolderId = null;
  state.selectedTags = [];
  renderSidebar();
  renderContent();
}

function selectFolder(folderId, el) {
  document.querySelectorAll('.nav-item').forEach(function(n) { n.classList.remove('active'); });
  document.querySelectorAll('.folder-item').forEach(function(f) { f.classList.remove('active'); });
  el.classList.add('active');
  state.currentView = 'folder';
  state.currentFolderId = folderId;
  state.selectedTags = [];
  renderSidebar();
  renderContent();
}

function toggleTagFilter(tag) {
  var idx = state.selectedTags.indexOf(tag);
  if (idx > -1) {
    state.selectedTags.splice(idx, 1);
  } else {
    state.selectedTags.push(tag);
  }
  renderSidebar();
  renderContent();
}

/* handleSearch 已替换为 performSearch（点击搜索按钮后显示结果） */

/* ========== Sort ========== */
function toggleSortDropdown(e) {
  e.stopPropagation();
  document.getElementById('sort-dropdown').classList.toggle('show');
}

function setSort(mode, el) {
  state.sortMode = mode;
  document.querySelectorAll('.sort-option').forEach(function(o) { o.classList.remove('active'); });
  el.classList.add('active');
  document.getElementById('sort-label').textContent = el.textContent;
  document.getElementById('sort-dropdown').classList.remove('show');
  renderContent();
}

document.addEventListener('click', function() {
  var sortDropdown = document.getElementById('sort-dropdown');
  if (sortDropdown) sortDropdown.classList.remove('show');
  document.getElementById('context-menu').classList.remove('show');
});

/* ========== View Mode ========== */
function switchViewMode(mode) {
  state.viewMode = mode;
  document.getElementById('grid-view-btn').classList.toggle('active', mode === 'grid');
  document.getElementById('list-view-btn').classList.toggle('active', mode === 'list');
  renderContent();
}

/* ========== Content Rendering ========== */
function getFilteredMaterials() {
  var materials = displayableMaterials().slice();

  if (state.currentView === 'recent') {
    materials = materials.filter(function(m) { return (new Date() - new Date(m.createdAt)) / 1000 < 86400 * 7; });
  } else if (state.currentView === 'uncategorized') {
    materials = materials.filter(function(m) { return m.folderId == null; });
  } else if (state.currentView === 'folder') {
    /* 选中一级文件夹时，同时展示其子文件夹内的素材 */
    var folderIds = [state.currentFolderId].concat(getDescendantFolderIds(state.currentFolderId));
    materials = materials.filter(function(m) { return folderIds.indexOf(m.folderId) > -1; });
  }

  if (state.selectedTags.length > 0) {
    materials = materials.filter(function(m) {
      return state.selectedTags.every(function(tag) { return (m.tags || []).indexOf(tag) > -1; });
    });
  }

  if (state.searchQuery) {
    materials = materials.filter(function(m) {
      var inTags = (m.tags || []).some(function(t) { return t.toLowerCase().indexOf(state.searchQuery) > -1; });
      var inDesc = (m.description || '').toLowerCase().indexOf(state.searchQuery) > -1;
      /* 仅在标签与描述中匹配，不对任何文件夹名生效 */
      return inTags || inDesc;
    });
  }

  if (state.sortMode === 'newest') {
    materials.sort(function(a, b) { return new Date(b.createdAt) - new Date(a.createdAt); });
  } else if (state.sortMode === 'oldest') {
    materials.sort(function(a, b) { return new Date(a.createdAt) - new Date(b.createdAt); });
  } else if (state.sortMode === 'name') {
    materials.sort(function(a, b) { return (a.tags[0] || '').localeCompare(b.tags[0] || ''); });
  }

  return materials;
}

function renderContent() {
  var materials = getFilteredMaterials();
  var container = document.getElementById('material-container');
  var title = document.getElementById('section-title');
  var count = document.getElementById('section-count');
  var filterChips = document.getElementById('filter-chips');

  var filterChips = document.getElementById('filter-chips');
  var sectionHeader = filterChips ? filterChips.closest('.section-header') : null;

  if (state.currentView === 'all') title.textContent = '全部素材';
  else if (state.currentView === 'recent') title.textContent = '最近添加';
  else if (state.currentView === 'uncategorized') title.textContent = '未分类';
  else if (state.currentView === 'folder') {
    var folder = state.folders.find(function(f) { return f.id === state.currentFolderId; });
    title.textContent = folder ? folder.name : '文件夹';
  }
  count.textContent = materials.length + ' 项';

  /* 始终隐藏筛选标签显示区，保持顶部留白一致（未选中标签时不出现空白区域） */
  if (sectionHeader) {
    sectionHeader.style.display = 'none';
  }

  filterChips.innerHTML = '';
  if (state.selectedTags.length > 0) {
    state.selectedTags.forEach(function(tag) {
      var chip = document.createElement('div');
      chip.className = 'filter-chip active';
      chip.style.cursor = 'pointer';
      chip.textContent = tag;
      chip.onclick = function() { toggleTagFilter(tag); };
      filterChips.appendChild(chip);
    });
  }

  if (materials.length === 0) {
    if (displayableMaterials().length === 0) {
      container.innerHTML =
        '<div class="empty-state">' +
          '<svg width="64" height="64" viewBox="0 0 64 64" fill="none" class="empty-icon">' +
            '<rect x="8" y="8" width="22" height="22" rx="4" fill="#E8E8E8"/>' +
            '<rect x="34" y="8" width="22" height="22" rx="4" fill="#F5F0E8"/>' +
            '<rect x="8" y="34" width="22" height="22" rx="4" fill="#F5F0E8"/>' +
            '<rect x="34" y="34" width="22" height="22" rx="4" fill="#E8E8E8"/>' +
          '</svg>' +
          '<div class="empty-title">还没有素材</div>' +
          '<div class="empty-desc">在任意网站看到喜欢的图片，右键复制后回到这里按 Ctrl+V / Cmd+V 粘贴即可收集</div>' +
          '<div class="empty-paste-hint">⌘V 粘贴图片开始收集</div>' +
        '</div>';
    } else {
      container.innerHTML =
        '<div class="empty-state">' +
          '<svg width="48" height="48" viewBox="0 0 48 48" fill="none" class="empty-icon">' +
            '<circle cx="22" cy="22" r="16" stroke="#E8E8E8" stroke-width="2"/>' +
            '<path d="M34 34L42 42" stroke="#E8E8E8" stroke-width="2" stroke-linecap="round"/>' +
          '</svg>' +
          '<div class="empty-title">没有找到匹配的素材</div>' +
          '<div class="empty-desc">试试调整搜索关键词或筛选条件</div>' +
        '</div>';
    }
    return;
  }

  container.innerHTML = '';
  if (state.viewMode === 'grid') {
    var grid = document.createElement('div');
    grid.className = 'material-grid';
    materials.forEach(function(m) { grid.appendChild(createCard(m)); });
    container.appendChild(grid);
  } else {
    var list = document.createElement('div');
    list.className = 'material-list';
    materials.forEach(function(m) { list.appendChild(createListItem(m)); });
    container.appendChild(list);
  }
  /* 更新返回按钮显隐 */
  updateBackNavButton();
  /* 把视频/PDF 占位替换成真正的内嵌预览 */
  renderInlinePreviews();
}

function createCard(m) {
  var card = document.createElement('div');
  card.className = 'material-card' + (m.images && m.images.length > 1 ? ' image-group-card' : '');
  card.onclick = function(e) {
    if (e.target.closest('.card-fav')) return;
    openDetail(m.id);
  };
  card.oncontextmenu = function(e) {
    e.preventDefault();
    showContextMenu(e, m.id);
  };

  var hasAnnotations = m.annotations && m.annotations.length > 0;
  var kind = getMaterialKind(m);
  var isImg = kind === 'image';
  var isOtherFile = kind === 'other';

  card.innerHTML =
    '<div class="card-image' + (isOtherFile ? ' card-file-info' : '') + '">' +
      (isOtherFile ? fileInfoCardHtml(m) : filePreviewHtml(m, 'inline')) +
      (m.images && m.images.length > 1 ? '<span class="group-count">组图 · ' + m.images.length + ' 张</span>' : '') +
      '<div class="card-hover-overlay">' +
        '<button class="card-overlay-heart' + (m.favorite ? ' active' : '') + '" onclick="event.stopPropagation();toggleCardLove(\'' + m.id + '\', this)" title="最爱">' +
          '<svg width="14" height="14" viewBox="0 0 16 16" fill="' + (m.favorite ? 'currentColor' : 'none') + '"><path d="M8 13.5S2.5 10 2.5 6C2.5 4 4 2.5 6 2.5C7 2.5 7.5 3 8 3.5C8.5 3 9 2.5 10 2.5C12 2.5 13.5 4 13.5 6C13.5 10 8 13.5 8 13.5Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>' +
        '</button>' +
        '<div class="card-overlay-actions">' +
          (m.linkUrl ?
          '<button class="card-overlay-btn" onclick="event.stopPropagation();openMaterialLink(\'' + m.id + '\')" title="打开链接">' +
            '<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M6.5 3H3.5C2.7 3 2 3.7 2 4.5V12.5C2 13.3 2.7 14 3.5 14H11.5C12.3 14 13 13.3 13 12.5V9.5M9 2H14V7M14 2L7.5 8.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
          '</button>' : '') +
          '<button class="card-overlay-btn" onclick="event.stopPropagation();downloadMaterial(\'' + m.id + '\')" title="下载">' +
            '<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M8 2V10M8 10L5 7M8 10L11 7M3 13H13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
          '</button>' +
          (isImg ?
          '<button class="card-overlay-btn" onclick="event.stopPropagation();copyMaterialImage(\'' + m.id + '\')" title="复制">' +
            '<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><rect x="5" y="5" width="8" height="8" rx="1.5" stroke="currentColor" stroke-width="1.5"/><path d="M3 10V3C3 2.5 3.5 3 4 3H10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>' +
          '</button>' : '') +
        '</div>' +
      '</div>' +
      '<div class="card-fav ' + (m.favorite ? 'active' : '') + '" onclick="event.stopPropagation(); toggleCardLove(\'' + m.id + '\', this)">' +
        '<svg width="16" height="16" viewBox="0 0 16 16" fill="none">' +
          '<path d="M8 13.5S2.5 10 2.5 6C2.5 4 4 2.5 6 2.5C7 2.5 7.5 3 8 3.5C8.5 3 9 2.5 10 2.5C12 2.5 13.5 4 13.5 6C13.5 10 8 13.5 8 13.5Z" ' +
          'fill="' + (m.favorite ? '#E0524D' : 'none') + '" stroke="' + (m.favorite ? '#E0524D' : '#6B6B6B') + '" stroke-width="1.5" stroke-linejoin="round"/>' +
        '</svg>' +
      '</div>' +
      (hasAnnotations ?
        '<div class="card-annotation-badge show">' +
          '<svg width="10" height="10" viewBox="0 0 10 10" fill="none">' +
            '<path d="M2 8C2 8 3 5 5 3.5C6 2.5 8 1.5 9 1C8.5 2 7.5 4 6.5 5C5 7 2 8 2 8Z" fill="#fff"/>' +
          '</svg>' +
          m.annotations.length +
        '</div>' : '') +
    '</div>';
  return card;
}

function createListItem(m) {
  var item = document.createElement('div');
  item.className = 'list-item';
  item.onclick = function() { openDetail(m.id); };
  item.oncontextmenu = function(e) {
    e.preventDefault();
    showContextMenu(e, m.id);
  };
  item.innerHTML =
    '<div class="list-thumb">' +
      filePreviewHtml(m, 'inline') +
    '</div>' +
    '<div class="list-info">' +
      '<div class="list-tags">' + (m.tags || []).map(function(t) { return escapeHtml(t); }).join('  ') + '</div>' +
      '<div class="list-desc">' + escapeHtml(m.description || '无描述') + '</div>' +
    '</div>' +
    '<div class="list-date">' + formatDate(m.createdAt) + '</div>';
  return item;
}

/* ========== Material Actions ========== */
function toggleFavorite(id) {
  var m = state.materials.find(function(x) { return x.id === id; });
  if (m) {
    m.favorite = !m.favorite;
    saveData();
    renderSidebar();
    renderContent();
    showToast(m.favorite ? '已收藏' : '已取消收藏');
  }
}

/* 从完整 COS URL 里提取对象 key（直接读 URL，不依赖 config 的 bucket/region） */
function cosKeyFromUrl(u) {
  if (!u || u.indexOf('data:') === 0) return '';
  var idx = u.indexOf('.myqcloud.com/');
  if (idx === -1) return '';
  return u.slice(idx + '.myqcloud.com/'.length) || '';
}

/* ========== 素材有效性校验（让计数与「网页里实际能显示的素材」一致） ========== */
/* 逐个 HEAD 校验云端文件是否还存在，结论写入 m._exists：
   - 本地 data: 素材 → 始终存在
   - 明确 404 / NoSuchKey → _exists = false（失效，需隐藏/不计）
   - 其它错误（权限/网络）→ 视为存在，避免误隐藏
   每次打开都重新校验（不缓存「存在」结论），这样你在桶里删掉文件后能被即时检测到。 */
async function verifyMaterialExists() {
  if (!isCosConfigured()) {
    state.materials.forEach(function(m) { m._exists = true; });
    return;
  }
  var cos = getCosClient();
  if (!cos) { state.materials.forEach(function(m) { m._exists = true; }); return; }
  var config = loadCosConfig();
  var bucket = config.bucket, region = config.region;
  for (var i = 0; i < state.materials.length; i++) {
    var m = state.materials[i];
    var url = getMaterialUrl(m) || m.thumb || '';
    var key = cosKeyFromUrl(url);
    if (!key) { m._exists = true; continue; }            // 本地素材 / 无云端 URL → 视为存在
    try {
      await cos.headObject({ Bucket: bucket, Region: region, Key: key });
      m._exists = true;
    } catch (err) {
      var code = extractCosErrorCode(err);
      var status = err && err.statusCode;
      var gone = (code === 'NoSuchKey' || code === 'NoSuchObject' || code === 404 || status === 404);
      m._exists = gone ? false : true;                  // 仅明确「不存在」才判定失效
    }
  }
}
/* 未校验（_exists 为 undefined）时按「可显示」处理，避免加载前误隐藏 */
function isDisplayable(m) { return m._exists !== false; }
function displayableMaterials() { return state.materials.filter(isDisplayable); }
function rerenderAll() { renderSidebar(); renderContent(); renderHeroFavorites(); }

/* 从 COS 存储桶删除对象：传入完整 URL 数组，自动提取 key 并逐个删除。
   data: 开头的本地 base64 会被跳过（无桶对象）。
   返回 { deleted:[key...], failed:[key...] }，便于上层判断本地记录是否移除。 */
async function deleteFromCos(urls) {
  var config = loadCosConfig();
  var cos = getCosClient();
  if (!config || !cos) return { deleted: [], failed: urls.slice() };
  var bucket = config.bucket, region = config.region;
  var keys = [];
  urls.forEach(function(u) {
    var k = cosKeyFromUrl(u);
    if (k) keys.push(k);
  });
  var deleted = [], failed = [];
  for (var i = 0; i < keys.length; i++) {
    try {
      await cos.deleteObject({ Bucket: bucket, Region: region, Key: keys[i] });
      deleted.push(keys[i]);
    } catch (e) {
      console.error('COS 删除失败:', keys[i], e);
      failed.push(keys[i]);
    }
  }
  return { deleted: deleted, failed: failed };
}

/* 清理失效素材：逐个 head 云端文件，文件已不存在（404 / NoSuchKey）的本地记录将被清除。
   注意：仅当 head 明确返回「不存在」才判定失效；权限/网络等其它错误一律按「无法确认」保留，避免误删。 */
async function cleanupInvalidMaterials() {
  if (!isCosConfigured()) {
    showToast('未配置云存储，无法检测云端文件是否存在', 'error');
    return;
  }
  var cos = getCosClient();
  if (!cos) {
    showToast('COS 客户端初始化失败，请检查配置', 'error');
    return;
  }
  var config = loadCosConfig();
  var bucket = config.bucket, region = config.region;

  var btn = document.getElementById('cos-cleanup-btn');
  var originalText = btn ? btn.textContent : '';
  if (btn) { btn.textContent = '检测中…'; btn.disabled = true; }

  var invalidIds = [];
  var checked = 0;
  try {
    for (var i = 0; i < state.materials.length; i++) {
      var m = state.materials[i];
      var orig = getMaterialUrl(m);
      var key = cosKeyFromUrl(orig) || cosKeyFromUrl(m.thumb);
      checked++;
      if (!key) continue;   // 无云端 URL（本地 base64）→ 视为有效，跳过
      try {
        await cos.headObject({ Bucket: bucket, Region: region, Key: key });
        // 存在 → 有效，什么都不做
      } catch (err) {
        var code = extractCosErrorCode(err);
        var status = err && err.statusCode;
        // 明确不存在才判定失效
        if (code === 'NoSuchKey' || code === 'NoSuchObject' || status === 404 || code === 404) {
          invalidIds.push(m.id);
        }
        // 其它错误（AccessDenied / 网络等）→ 无法确认，保留
      }
    }
  } finally {
    if (btn) { btn.textContent = originalText; btn.disabled = false; }
  }

  if (!invalidIds.length) {
    showToast('没有发现失效素材（' + checked + ' 个云端素材均正常或无法确认）', 'success');
    return;
  }

  if (!confirm('发现 ' + invalidIds.length + ' 个素材的云端文件已不存在（图片/视频/PDF 已丢失）。\n确定清除这些本地记录吗？此操作不可恢复。')) {
    return;
  }

  state.materials = state.materials.filter(function(m) { return invalidIds.indexOf(m.id) === -1; });
  saveData();
  renderSidebar();
  renderContent();
  showToast('已清除 ' + invalidIds.length + ' 个失效素材', 'success');
}

async function deleteMaterial(id) {
  if (!confirm('确定要删除这个素材吗？\n（将同时从云端存储桶删除原始文件，操作不可恢复）')) return;
  var m = state.materials.find(function(x) { return x.id === id; });
  if (!m) return;

  // 收集需要删除的桶对象 URL（原图 / 视频 / PDF + 缩略图）
  var cosUrls = [];
  var orig = getMaterialUrl(m);
  if (orig) cosUrls.push(orig);
  if (m.thumb) cosUrls.push(m.thumb);
  (m.images || []).forEach(function(image) {
    if (image.url) cosUrls.push(image.url);
    if (image.thumb) cosUrls.push(image.thumb);
  });
  // 相同文件可能同时属于单图或其他组图，保留仍被引用的对象。
  var retainedUrls = new Set();
  state.materials.filter(function(other) { return other.id !== id; }).forEach(function(other) {
    retainedUrls.add(getMaterialUrl(other));
    retainedUrls.add(other.thumb);
    (other.images || []).forEach(function(image) { retainedUrls.add(image.url); retainedUrls.add(image.thumb); });
  });
  cosUrls = Array.from(new Set(cosUrls)).filter(function(url) { return !retainedUrls.has(url); });

  if (isCosConfigured() && cosUrls.length) {
    var res = await deleteFromCos(cosUrls);
    if (res.failed.length) {
      // 桶删除失败 → 保留本地记录，避免变成无指针的孤儿文件
      showToast('云端文件删除失败，已保留本地记录以防丢失', 'error');
      return;
    }
  }

  state.materials = state.materials.filter(function(x) { return x.id !== id; });
  saveData();
  renderSidebar();
  renderContent();
  showToast('已删除（含云端文件）', 'success');
}

function downloadMaterial(id) {
  var m = state.materials.find(function(x) { return x.id === id; });
  if (!m) return;
  if (state.detailMaterialId === id && m.images) m = Object.assign({}, m, m.images[state.detailImageIndex || 0]);
  var url = getMaterialUrl(m);
  if (!url) { showToast('素材地址缺失', 'error'); return; }
  var a = document.createElement('a');
  a.href = url;
  var ext = getExtFromMaterial(m);
  var baseName = m.name ? stripExt(m.name) : ('mosaic_' + m.id);
  a.download = baseName + '.' + ext;
  a.target = '_blank';
  a.click();
  showToast('开始下载...', 'success');
}

/* ========== Context Menu ========== */
function hideContextMenu() {
  var menu = document.getElementById('context-menu');
  if (menu) menu.classList.remove('show');
}

function showContextMenu(e, materialId) {
  state.contextMaterialId = materialId;
  var menu = document.getElementById('context-menu');
  menu.classList.add('show');
  menu.style.left = e.clientX + 'px';
  menu.style.top = e.clientY + 'px';

  var m = state.materials.find(function(x) { return x.id === materialId; });
  var loveText = document.getElementById('context-love-text');
  if (loveText && m) {
    loveText.textContent = m.favorite ? '取消最爱' : '加入最爱';
  }

  var rect = menu.getBoundingClientRect();
  if (rect.right > window.innerWidth) {
    menu.style.left = (window.innerWidth - rect.width - 10) + 'px';
  }
  if (rect.bottom > window.innerHeight) {
    menu.style.top = (window.innerHeight - rect.height - 10) + 'px';
  }
}

/* 右键菜单：滚动/点击其他区域时自动关闭 */
document.addEventListener('scroll', hideContextMenu, { passive: true });
document.addEventListener('wheel', hideContextMenu, { passive: true });
document.addEventListener('click', function(e) {
  var menu = document.getElementById('context-menu');
  if (menu && menu.classList.contains('show') && !menu.contains(e.target)) {
    hideContextMenu();
  }
}, { capture: true });

function contextAction(action) {
  var id = state.contextMaterialId;
  document.getElementById('context-menu').classList.remove('show');
  if (!id) return;

  if (action === 'love') toggleLove(id);
  else if (action === 'copy') copyMaterialImage(id);
  else if (action === 'edit') openEditModal(id);
  else if (action === 'download') downloadMaterial(id);
  else if (action === 'delete') deleteMaterial(id);
}

function copyMaterialImage(id) {
  var m = state.materials.find(function(x) { return x.id === id; });
  if (!m) return;
  if (state.detailMaterialId === id && m.images) m = Object.assign({}, m, { image: m.images[state.detailImageIndex || 0].url });
  if (getMaterialKind(m) !== 'image') { showToast('仅图片支持复制到剪贴板', 'error'); return; }

  var doCopy = function(blob) {
    if (navigator.clipboard && navigator.clipboard.write && typeof ClipboardItem !== 'undefined') {
      var data = {};
      data[blob.type] = blob;
      var item = new ClipboardItem(data);
      navigator.clipboard.write([item]).then(function() {
        showToast('图片已复制到剪贴板', 'success');
      }).catch(function(err) {
        showToast('复制失败：' + (err.message || '浏览器不支持'), 'error');
      });
    } else {
      showToast('当前浏览器不支持复制图片，请使用下载功能', 'error');
    }
  };

  if (m.image.indexOf('data:') === 0) {
    var arr = m.image.split(',');
    var mime = arr[0].match(/:(.*?);/)[1];
    var bstr = atob(arr[1]);
    var n = bstr.length;
    var u8arr = new Uint8Array(n);
    for (var i = 0; i < n; i++) {
      u8arr[i] = bstr.charCodeAt(i);
    }
    doCopy(new Blob([u8arr], { type: mime }));
  } else {
    fetch(m.image)
      .then(function(res) { return res.blob(); })
      .then(doCopy)
      .catch(function() {
        showToast('获取图片失败，请尝试下载', 'error');
      });
  }
}

/* ========== Love / Favorite 10 ========== */
function hashString(str) {
  var hash = 0;
  for (var i = 0; i < str.length; i++) {
    var char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash;
  }
  return Math.abs(hash);
}

function seededRandom(seed) {
  var x = Math.sin(seed) * 10000;
  return x - Math.floor(x);
}

var heroRenderId = 0;
var heroImgDimCache = {};
var heroResizeTimer;

function renderHeroFavorites() {
  var container = document.getElementById('hero-favorites');
  if (!container) return;
  var favorites = displayableMaterials().filter(function(m) { return m.favorite; }).slice(0, 10);
  var myRenderId = ++heroRenderId;
  container.innerHTML = '';

  if (favorites.length === 0) {
    container.innerHTML =
      '<div class="hero-empty" style="position:absolute; top:50%; left:50%; transform:translate(-50%,-50%); text-align:center; color:var(--text-placeholder); font-size:14px; line-height:1.6;">' +
        '<div style="font-size:48px; margin-bottom:12px; opacity:.3">♡</div>' +
        '暂无最爱素材<br>右键素材选择「加入最爱」' +
      '</div>';
    return;
  }

  /* --- 布局参数（需与 CSS .hero-favorites / .hero-col 一致） --- */
  var isMobile = window.innerWidth <= 768;
  var paddingX = isMobile ? 12 : 60;
  var paddingTop = isMobile ? 80 : 100;
  var paddingBottom = isMobile ? 12 : 60;
  var colGap = isMobile ? 8 : 24;
  var itemGap = isMobile ? 8 : 24;

  var heroEl = document.getElementById('hero');
  var availW = heroEl.clientWidth - 2 * paddingX;
  var availH = heroEl.clientHeight - paddingTop - paddingBottom;

  /* 响应式列数（在现有规则基础上）：
     宽屏保持 5 列，且最左列作为「稀疏列」只放 1 张，做杂志感留白；
     当屏幕变窄、单列图片宽度低于阈值时，整体减少一列，
     同时去掉最左稀疏列 → 剩余列变宽，图片更大。
     （即「最左列空着 → 列数 -1」的响应式实现：屏窄到稀疏列无存在必要时就移除它） */
  var MIN_IMG_W = 140;   /* 单列图片最小可接受宽度，低于此值就减一列 */
  function pickColCount() {
    var n = 5;
    while (n > 2) {
      var share = (availW - (n - 1) * colGap) / n;
      var w = share * 4 / 5;
      if (w >= MIN_IMG_W) break;
      n--;
    }
    return n;
  }
  var colCount = pickColCount();
  var useSparseLeft = (colCount === 5);   /* 仅满列数时保留最左稀疏列 */
  var equalShare = (availW - (colCount - 1) * colGap) / colCount;
  var imgWidth = equalShare * 4 / 5;      /* 图片实际宽度 = 列宽的 4/5 */

  /* --- 预加载图片获取真实宽高（带缓存，resize 时不重复请求） --- */
  var items = [];
  var loaded = 0;
  var total = favorites.length;

  favorites.forEach(function(m, idx) {
    function onReady(w, h) {
      items[idx] = { material: m, displayHeight: imgWidth * (h / w) };
      loaded++;
      if (loaded === total && myRenderId === heroRenderId) doHeroLayout();
    }
    var kind = getMaterialKind(m);
    var url = getMaterialUrl(m);

    if (kind === 'image') {
      if (heroImgDimCache[m.image]) {
        onReady(heroImgDimCache[m.image].w, heroImgDimCache[m.image].h);
      } else {
        var img = new Image();
        img.onload = function() {
          heroImgDimCache[m.image] = { w: img.naturalWidth, h: img.naturalHeight };
          onReady(img.naturalWidth, img.naturalHeight);
        };
        img.onerror = function() {
          heroImgDimCache[m.image] = { w: 1, h: 1 };
          onReady(1, 1);
        };
        img.src = m.image;
      }
    } else if (kind === 'pdf') {
      /* 用 pdf.js 渲染第一页作为最爱区预览图 */
      if (m._pdfHeroThumbUrl) {
        var cachedImg = new Image();
        cachedImg.onload = function() {
          onReady(cachedImg.naturalWidth, cachedImg.naturalHeight);
        };
        cachedImg.onerror = function() { onReady(1, 1); };
        cachedImg.src = m._pdfHeroThumbUrl;
      } else {
        renderPdfFirstPage(url, function(dataUrl) {
          m._pdfHeroThumbUrl = dataUrl;
          var pdfImg = new Image();
          pdfImg.onload = function() {
            onReady(pdfImg.naturalWidth, pdfImg.naturalHeight);
          };
          pdfImg.onerror = function() { onReady(1, 1); };
          pdfImg.src = dataUrl;
        }, function() { onReady(1, 1); });
      }
    } else if (kind === 'video') {
      /* 获取视频原始尺寸，让瀑布流按真实比例布局 */
      var video = document.createElement('video');
      video.preload = 'metadata';
      video.muted = true;
      video.playsInline = true;
      video.onloadedmetadata = function() {
        onReady(video.videoWidth || 1280, video.videoHeight || 720);
      };
      video.onerror = function() { onReady(1, 1); };
      video.src = url;
    } else {
      /* 其他格式用 1:1 正方形图标占位参与布局 */
      onReady(1, 1);
    }
  });

  /* --- Best-Fit 装箱算法：将图片分配到 colCount 列 ---
     遍历每张图，找到能放下且剩余空间最小的列（最佳适配）。
     若所有列都放不下，放入当前最矮的列。
     最左列（index colCount-1）在 useSparseLeft 时只允许放 1 张。
     flex-direction: row-reverse 使列从右向左排列。 */
  function doHeroLayout() {
    var cols = [];
    var colH = [];
    for (var k = 0; k < colCount; k++) { cols.push([]); colH.push(0); }
    var leftIdx = colCount - 1;

    items.forEach(function(item) {
      var bestCol = -1;
      var bestWaste = Infinity;

      for (var c = 0; c < colCount; c++) {
        if (useSparseLeft && c === leftIdx && colH[c] > 0) continue;
        var g = colH[c] > 0 ? itemGap : 0;
        var newH = colH[c] + g + item.displayHeight;
        if (newH <= availH) {
          var waste = availH - newH;
          if (waste < bestWaste) { bestWaste = waste; bestCol = c; }
        }
      }

      /* 所有列都放不下 → 放入最矮的列（最左稀疏列已有图则跳过） */
      if (bestCol === -1) {
        var minH = Infinity;
        for (var c = 0; c < colCount; c++) {
          if (useSparseLeft && c === leftIdx && colH[c] > 0) continue;
          if (colH[c] < minH) { minH = colH[c]; bestCol = c; }
        }
      }

      var g = colH[bestCol] > 0 ? itemGap : 0;
      colH[bestCol] += g + item.displayHeight;
      cols[bestCol].push(item);
    });

    /* 渲染 colCount 列（CSS row-reverse 自动从右向左） */
    container.innerHTML = '';
    for (var i = 0; i < colCount; i++) {
      var colDiv = document.createElement('div');
      colDiv.className = 'hero-col';
      colDiv.style.width = imgWidth + 'px';
      cols[i].forEach(function(item) {
        var card = document.createElement('div');
        card.className = 'hero-favorite-item';
        var mid = item.material.id;
        card.onclick = function(e) {
          if (e.target.closest('.hero-fav-overlay')) return;
          openDetail(mid);
        };
        card.oncontextmenu = function(e) { e.preventDefault(); e.stopPropagation(); showContextMenu(e, mid); };
        card.innerHTML =
          '<div class="hero-fav-overlay">' +
          '<button class="hero-fav-heart' + (item.material.favorite ? ' active' : '') + '" onclick="event.stopPropagation();toggleLove(' + '\'' + mid + '\'' + ')" title="最爱">' +
            '<svg width="14" height="14" viewBox="0 0 16 16" fill="' + (item.material.favorite ? 'currentColor' : 'none') + '">' +
              '<path d="M8 13.5S2.5 10 2.5 6C2.5 4 4 2.5 6 2.5C7 2.5 7.5 3 8 3.5C8.5 3 9 2.5 10 2.5C12 2.5 13.5 4 13.5 6C13.5 10 8 13.5 8 13.5Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>' +
            '</svg>' +
          '</button>' +
          '<div class="hero-fav-actions">' +
            '<button class="hero-fav-action-btn" onclick="event.stopPropagation();downloadMaterial(' + '\'' + mid + '\'' + ')" title="下载">' +
              '<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M8 2V10M8 10L5 7M8 10L11 7M3 13H13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
            '</button>' +
            (getMaterialKind(item.material) === 'image' ?
            '<button class="hero-fav-action-btn" onclick="event.stopPropagation();copyMaterialImage(' + '\'' + mid + '\'' + ')" title="复制">' +
              '<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><rect x="5" y="5" width="8" height="8" rx="1.5" stroke="currentColor" stroke-width="1.5"/><path d="M3 10V3C3 2.5 3.5 3 4 3H10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>' +
            '</button>' : '') +
            '</div>' +
          '</div>' +
          (getMaterialKind(item.material) === 'image'
            ? '<img src="' + item.material.image + '" alt="" loading="lazy">'
            : getMaterialKind(item.material) === 'pdf'
              ? '<img src="' + (item.material._pdfHeroThumbUrl || '') + '" alt="" loading="lazy" style="width:100%; height:auto; display:block; pointer-events:none;">'
              : getMaterialKind(item.material) === 'video'
                ? '<video src="' + getMaterialUrl(item.material) + '" autoplay muted loop playsinline disablePictureInPicture preload="metadata" style="width:100%; height:auto; pointer-events:none; display:block;"></video>'
                : '<div class="hero-file-preview" style="height:' + Math.round(item.displayHeight) + 'px;">' + filePreviewHtml(item.material) + '</div>');
        colDiv.appendChild(card);
      });
      container.appendChild(colDiv);
    }
  }
}

function updateLoveButton(btn, isFavorite) {
  if (!btn) return;
  btn.classList.toggle('active', isFavorite);
  var textSpan = btn.querySelector('span');
  if (textSpan) textSpan.textContent = isFavorite ? '取消最爱' : '加入最爱';
}

function toggleLove(id, callback) {
  var m = state.materials.find(function(x) { return x.id === id; });
  if (!m) return;

  if (m.favorite) {
    m.favorite = false;
    saveData();
    renderSidebar();
    renderContent();
    showToast('已取消最爱');
    if (callback) callback(false);
  } else {
    var currentFavorites = state.materials.filter(function(x) { return x.favorite; });
    if (currentFavorites.length >= 10) {
      showReplaceFavoriteModal(id, callback);
    } else {
      m.favorite = true;
      saveData();
      renderSidebar();
      renderContent();
      showToast('已加入最爱');
      if (callback) callback(true);
    }
  }
}

function toggleEditLove() {
  if (!state.editingMaterial) return;
  var btn = document.getElementById('edit-love-btn');
  state.editLove = !state.editLove;
  updateLoveButton(btn, state.editLove);
  showToast(state.editLove ? '已加入最爱' : '已取消最爱');
}

function showReplaceFavoriteModal(newId, callback) {
  var favorites = displayableMaterials().filter(function(m) { return m.favorite; }).slice(0, 10);
  var overlay = document.createElement('div');
  overlay.className = 'modal-overlay show';
  overlay.style.zIndex = '11000';
  overlay.style.alignItems = 'center';
  overlay.style.justifyContent = 'center';
  overlay.innerHTML =
    '<div class="modal-card" style="width: 540px; height: auto; max-height: 90vh; flex-direction: column; padding: 0; overflow: hidden;">' +
      '<div style="padding: 28px 28px 20px; border-bottom: 1px solid var(--border);">' +
        '<div style="font-size: 18px; font-weight: 600; margin-bottom: 4px;">最爱图片已满</div>' +
        '<div style="font-size: 13px; color: var(--text-secondary);">最多只能保留 10 张最爱图片，请选择一张替换</div>' +
      '</div>' +
      '<div style="padding: 20px 28px; display: grid; grid-template-columns: repeat(5, 1fr); gap: 10px; max-height: 320px; overflow-y: auto;">' +
        favorites.map(function(m) {
          return '<div class="replace-favorite-item" data-id="' + m.id + '" style="aspect-ratio: 1; border-radius: 8px; overflow: hidden; cursor: pointer; border: 2px solid transparent; opacity: .8; transition: .2s;">' +
            filePreviewHtml(m) +
          '</div>';
        }).join('') +
      '</div>' +
      '<div style="padding: 0 28px 28px; display: flex; justify-content: flex-end; gap: 10px;">' +
        '<button class="btn btn-secondary" id="replace-cancel">取消</button>' +
        '<button class="btn btn-primary" id="replace-confirm" disabled>确认替换</button>' +
      '</div>' +
    '</div>';

  document.body.appendChild(overlay);

  var selectedId = null;
  var items = overlay.querySelectorAll('.replace-favorite-item');
  items.forEach(function(item) {
    item.onclick = function() {
      items.forEach(function(i) { i.style.borderColor = 'transparent'; i.style.opacity = '.8'; });
      item.style.borderColor = 'var(--danger)';
      item.style.opacity = '1';
      selectedId = item.dataset.id;
      overlay.querySelector('#replace-confirm').disabled = false;
    };
  });

  overlay.querySelector('#replace-cancel').onclick = function() {
    overlay.remove();
  };
  overlay.querySelector('#replace-confirm').onclick = function() {
    if (!selectedId) return;
    var replaceM = state.materials.find(function(x) { return x.id === selectedId; });
    if (replaceM) replaceM.favorite = false;
    var newM = state.materials.find(function(x) { return x.id === newId; });
    if (newM) newM.favorite = true;
    saveData();
    renderSidebar();
    renderContent();
    showToast('已替换最爱图片');
    overlay.remove();
    if (callback) callback(true);
  };
  overlay.onclick = function(e) {
    if (e.target === overlay) overlay.remove();
  };
}

function toggleCardLove(id, el) {
  var m = state.materials.find(function(x) { return x.id === id; });
  if (!m) return;
  if (m.favorite) {
    m.favorite = false;
    saveData();
    showToast('已取消最爱');
  } else {
    var currentFavorites = state.materials.filter(function(x) { return x.favorite; });
    if (currentFavorites.length >= 10) {
      showReplaceFavoriteModal(id, function() {
        renderSidebar();
        renderContent();
      });
      return;
    } else {
      m.favorite = true;
      saveData();
      showToast('已加入最爱');
    }
  }
  renderSidebar();
  renderContent();
}

/* ========== Folder Management ========== */

/* ----- 层级辅助函数 ----- */
function getTopFolders() {
  return state.folders.filter(function(f) { return !f.parentId; });
}
function getChildFolders(parentId) {
  return state.folders.filter(function(f) { return f.parentId === parentId; });
}
/* 二级结构：某文件夹的所有后代（即其直接子文件夹）id 列表 */
function getDescendantFolderIds(id) {
  return getChildFolders(id).map(function(f) { return f.id; });
}
/* 统计文件夹素材数量。includeChildren=true 时含子文件夹素材（用于一级文件夹） */
function folderMaterialCount(folderId, includeChildren) {
  var ids = [folderId];
  if (includeChildren) ids = ids.concat(getDescendantFolderIds(folderId));
  return displayableMaterials().filter(function(m) { return ids.indexOf(m.folderId) > -1; }).length;
}
function isFolderExpanded(id) {
  return state.expandedFolders.indexOf(id) > -1;
}
/* 返回文件夹展示路径，子文件夹显示为「父级 / 子级」 */
function folderPathLabel(folder) {
  if (!folder) return '';
  if (folder.parentId) {
    var parent = state.folders.find(function(f) { return f.id === folder.parentId; });
    if (parent) return escapeHtml(parent.name) + ' / ' + escapeHtml(folder.name);
  }
  return escapeHtml(folder.name);
}
function toggleFolderExpand(id, e) {
  if (e) e.stopPropagation();
  var idx = state.expandedFolders.indexOf(id);
  if (idx > -1) state.expandedFolders.splice(idx, 1);
  else state.expandedFolders.push(id);
  renderSidebar();
}

/* 在侧边栏一级文件夹下方内联创建子文件夹 */
function startCreateSubfolder(parentId) {
  if (state.expandedFolders.indexOf(parentId) === -1) {
    state.expandedFolders.push(parentId);
  }
  renderSidebar();
  var wrap = document.querySelector('.folder-children[data-parent="' + parentId + '"]');
  if (!wrap) return;
  var addRow = wrap.querySelector('.new-subfolder-btn');
  var inputWrap = document.createElement('div');
  inputWrap.className = 'new-folder-input-wrapper folder-subitem';
  inputWrap.innerHTML =
    '<div class="folder-select-row">' +
      '<input type="text" class="new-folder-input" placeholder="子文件夹名称…">' +
      '<button type="button" class="folder-color-btn" onclick="openSidebarFolderColor(event, this)" title="选择标识色（可选）"><span class="folder-color-btn-dot"></span></button>' +
    '</div>';
  if (addRow) wrap.insertBefore(inputWrap, addRow);
  else wrap.appendChild(inputWrap);

  var input = inputWrap.querySelector('input');
  var submitted = false;
  function finish() { submitted = true; FolderColorPopover.hide(); if (inputWrap.parentNode) inputWrap.remove(); }
  input.onkeydown = function(e) {
    if (e.key === 'Enter' && input.value.trim() && !submitted) {
      e.preventDefault();
      createFolder(input.value.trim(), null, parentId, inputWrap._chosenColor || null);
      finish();
    } else if (e.key === 'Escape') {
      finish();
    }
  };
  input.onblur = function(e) {
    /* 若点击的是色彩按钮或浮层内部，不触发 finish（避免输入框被移除） */
    var rt = e.relatedTarget;
    if (rt && (rt.closest('.folder-color-btn') || rt.closest('.color-popover'))) return;
    if (input.value.trim() && !submitted) {
      createFolder(input.value.trim(), null, parentId, inputWrap._chosenColor || null);
    }
    finish();
  };
  input.focus();
}

function showNewFolderInput() {
  var folderList = document.getElementById('folder-list');
  var existing = folderList.querySelector('.new-folder-input-wrapper');
  if (existing) existing.remove();

  var wrapper = document.createElement('div');
  wrapper.className = 'new-folder-input-wrapper';
  wrapper.innerHTML =
    '<div class="folder-select-row">' +
      '<input type="text" class="new-folder-input" placeholder="文件夹名称…">' +
      '<button type="button" class="folder-color-btn" onclick="openSidebarFolderColor(event, this)" title="选择标识色（可选）"><span class="folder-color-btn-dot"></span></button>' +
    '</div>';

  var input = wrapper.querySelector('input');
  var submitted = false;

  function finish() {
    submitted = true;
    FolderColorPopover.hide();
    if (wrapper.parentNode) wrapper.remove();
  }

  input.onkeydown = function(e) {
    if (e.key === 'Enter' && input.value.trim() && !submitted) {
      e.preventDefault();
      createFolder(input.value.trim(), null, null, wrapper._chosenColor || null);
      finish();
    } else if (e.key === 'Escape') {
      finish();
    }
  };
  input.onblur = function(e) {
    /* 若点击的是色彩按钮或浮层内部，不触发 finish（避免输入框被移除） */
    var rt = e.relatedTarget;
    if (rt && (rt.closest('.folder-color-btn') || rt.closest('.color-popover'))) return;
    if (input.value.trim() && !submitted) {
      createFolder(input.value.trim(), null, null, wrapper._chosenColor || null);
    }
    finish();
  };

  folderList.appendChild(wrapper);
  input.focus();
}

/* ========== 文件夹内联编辑（侧边栏 hover 颜色图标 → 编辑按钮 → 内联编辑） ========== */
function startEditFolder(folderId) {
  var folder = state.folders.find(function(f) { return f.id === folderId; });
  if (!folder) return;

  /* 找到对应的 folder-item DOM */
  var items = document.querySelectorAll('.folder-item');
  var targetItem = null;
  for (var i = 0; i < items.length; i++) {
    /* 父级文件夹：检查 toggle 后的 trigger；子文件夹：直接是 trigger */
    var trigger = items[i].querySelector('.folder-edit-trigger');
    if (trigger && trigger.onclick && trigger.onclick.toString().indexOf(folderId) > -1) {
      targetItem = items[i];
      break;
    }
  }
  if (!targetItem) return;

  /* 保存原始 HTML 以便取消时恢复 */
  var origHTML = targetItem.innerHTML;
  targetItem.classList.add('editing');

  var curColor = folder.color || null;
  targetItem.innerHTML =
    '<div class="folder-edit-inline-wrapper">' +
      '<input type="text" class="folder-edit-input" value="' + escapeHtml(folder.name) + '" placeholder="文件夹名称…">' +
      '<button type="button" class="folder-color-btn' + (curColor ? ' has-color' : '') + '" onclick="openInlineFolderColor(event, this, \'' + folderId + '\')" title="选择标识色">' +
        '<span class="folder-color-btn-dot"' + (curColor ? ' style="background:' + curColor + '"' : '') + '></span>' +
      '</button>' +
    '</div>';

  var input = targetItem.querySelector('.folder-edit-input');
  var colorBtn = targetItem.querySelector('.folder-color-btn');
  var wrapperEl = targetItem.querySelector('.folder-edit-inline-wrapper');
  wrapperEl._chosenColor = curColor;

  var submitted = false;

  function finish() {
    submitted = true;
    FolderColorPopover.hide();
    targetItem.classList.remove('editing');
    renderSidebar();
  }

  function save() {
    var newName = input.value.trim();
    if (!newName) { finish(); return; }
    folder.name = newName;
    folder.color = wrapperEl._chosenColor || null;
    saveData();
    finish();
    showToast('文件夹已更新', 'success');
  }

  input.onkeydown = function(e) {
    if (e.key === 'Enter' && !submitted) { e.preventDefault(); save(); }
    else if (e.key === 'Escape') { finish(); }
  };

  input.onblur = function(e) {
    var rt = e.relatedTarget;
    if (rt && (rt.closest('.folder-color-btn') || rt.closest('.color-popover'))) return;
    if (!submitted) save();
  };

  /* 初始化颜色按钮状态 */
  updateFolderColorBtn(colorBtn, curColor);

  input.focus();
  input.select();
}

function openInlineFolderColor(e, btn, folderId) {
  e.stopPropagation();
  var wrap = btn.closest('.folder-edit-inline-wrapper');
  var cur = wrap ? wrap._chosenColor : null;
  FolderColorPopover.open(e, cur, function(color) {
    if (wrap) wrap._chosenColor = color;
    updateFolderColorBtn(btn, color);
  });
}

function createFolder(name, callback, parentId, color) {
  var folderColor = (color === undefined || color === null) ? null : color;
  var folder = { id: uid(), name: name, color: folderColor, parentId: parentId || null };
  state.folders.push(folder);
  /* 新建子文件夹后自动展开父级 */
  if (parentId && state.expandedFolders.indexOf(parentId) === -1) {
    state.expandedFolders.push(parentId);
  }
  saveData();
  renderSidebar();
  showToast(parentId ? '子文件夹已创建' : '文件夹已创建', 'success');
  if (callback) callback(folder);
  return folder;
}

/* 圆形颜色按钮 + 浮层 HSV 轮盘 */
function updateFolderColorBtn(btn, color) {
  if (!btn) return;
  var dot = btn.querySelector('.folder-color-btn-dot');
  if (color) {
    btn.classList.add('has-color');
    if (dot) dot.style.background = color;
  } else {
    btn.classList.remove('has-color');
    if (dot) dot.style.background = '';
  }
}

function openSidebarFolderColor(e, btn) {
  e.stopPropagation();
  var wrap = btn.closest('.new-folder-input-wrapper');
  var cur = wrap ? wrap._chosenColor : null;
  FolderColorPopover.open(e, cur, function(color) {
    if (wrap) wrap._chosenColor = color;
    updateFolderColorBtn(btn, color);
  });
}

function openFolderCreateColorPopover(e) {
  e.stopPropagation();
  var btn = document.getElementById('folder-create-color-btn');
  FolderColorPopover.open(e, state.folderCreateColor, function(color) {
    state.folderCreateColor = color;
    updateFolderColorBtn(btn, color);
  });
}

/* ========== 弹窗内文件夹 — 下拉选择 ========== */

function renderModalFolderSelect(selectedId) {
  var sel = document.getElementById('modal-folder-select');
  if (!sel) return;
  var html = '<option value="">未分类</option>';
  getTopFolders().forEach(function(f) {
    var sTop = (f.id === selectedId) ? ' selected' : '';
    html += '<option value="' + f.id + '"' + sTop + '>' + escapeHtml(f.name) + '</option>';
    getChildFolders(f.id).forEach(function(c) {
      var sSub = (c.id === selectedId) ? ' selected' : '';
      html += '<option value="' + c.id + '"' + sSub + '>\u2003\u2514 ' + escapeHtml(c.name) + '</option>';
    });
  });
  sel.innerHTML = html;
}

function onModalFolderSelectChange(value) {
  if (state.editingMaterial) {
    state.editingMaterial.folderId = value || null;
  }
}

/* ========== 弹窗内新建文件夹 — 选择一级/子文件夹的小弹窗 ========== */
function openFolderCreatePopup() {
  document.getElementById('folder-create-step-type').style.display = 'flex';
  document.getElementById('folder-create-step-form').style.display = 'none';
  document.getElementById('folder-create-input').value = '';
  state.folderCreateColor = null;
  updateFolderColorBtn(document.getElementById('folder-create-color-btn'), null);
  document.getElementById('folder-create-overlay').classList.add('show');
}

/* ========== 浮层 HSV 色彩轮盘 ========== */
var FolderColorPopover = {
  el: null, canvas: null, ctx: null, radius: 75,
  hue: 175, sat: 0.7, val: 0.75, onApply: null, _hex: '#6BA8A0',
  init: function() {
    this.el = document.getElementById('color-popover');
    this.canvas = document.getElementById('color-popover-wheel');
    if (!this.canvas) return;
    this.ctx = this.canvas.getContext('2d');
    this.radius = this.canvas.width / 2;
    this.draw();
    var self = this;
    var pick = function(e) {
      e.preventDefault();
      var rect = self.canvas.getBoundingClientRect();
      var cx = e.touches ? e.touches[0].clientX : e.clientX;
      var cy = e.touches ? e.touches[0].clientY : e.clientY;
      var x = (cx - rect.left) * (self.canvas.width / rect.width) - self.radius;
      var y = (cy - rect.top) * (self.canvas.height / rect.height) - self.radius;
      var r = Math.sqrt(x * x + y * y);
      var ang = Math.atan2(y, x);
      self.hue = (ang * 180 / Math.PI + 360) % 360;
      self.sat = Math.min(1, r / self.radius);
      self.refresh();
      self.commit();
    };
    var move = function(e) { if (e.buttons === 1 || (e.touches && e.touches.length)) pick(e); };
    this.canvas.addEventListener('mousedown', pick);
    this.canvas.addEventListener('mousemove', move);
    this.canvas.addEventListener('touchstart', pick, { passive: false });
    this.canvas.addEventListener('touchmove', move, { passive: false });
    var slider = document.getElementById('color-popover-bright');
    slider.addEventListener('input', function() {
      self.val = parseInt(slider.value, 10) / 100;
      self.refresh();
      self.commit();
    });
    document.getElementById('color-popover-clear').addEventListener('click', function() {
      self.commit(null);
      self.hide();
    });
    document.addEventListener('mousedown', function(ev) {
      if (!self.el.classList.contains('show')) return;
      if (self.el.contains(ev.target)) return;
      if (ev.target.closest && ev.target.closest('.folder-color-btn')) return;
      self.hide();
    });
    document.addEventListener('keydown', function(ev) {
      if (ev.key === 'Escape' && self.el.classList.contains('show')) self.hide();
    });
  },
  draw: function() {
    var c = this.ctx, R = this.radius, size = this.canvas.width;
    var img = c.createImageData(size, size);
    var d = img.data;
    for (var y = 0; y < size; y++) {
      for (var x = 0; x < size; x++) {
        var dx = x - R, dy = y - R;
        var r = Math.sqrt(dx * dx + dy * dy);
        var idx = (y * size + x) * 4;
        if (r <= R) {
          var hue = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
          var sat = Math.min(1, r / R);
          var rgb = hsvToRgb(hue, sat, 1);
          d[idx] = rgb[0]; d[idx + 1] = rgb[1]; d[idx + 2] = rgb[2]; d[idx + 3] = 255;
        } else {
          d[idx + 3] = 0;
        }
      }
    }
    c.putImageData(img, 0, 0);
  },
  refresh: function() {
    var rgb = hsvToRgb(this.hue, this.sat, this.val);
    var hex = rgbToHex(rgb[0], rgb[1], rgb[2]);
    this._hex = hex;
    var sw = document.getElementById('color-popover-swatch');
    if (sw) sw.style.background = hex;
    var hexEl = document.getElementById('color-popover-hex');
    if (hexEl) hexEl.textContent = hex.toUpperCase();
    var slider = document.getElementById('color-popover-bright');
    if (slider) slider.style.background = 'linear-gradient(to right, #808080, ' + rgbToHex(this.hue, this.sat, 1) + ')';
  },
  commit: function(override) {
    var color = (override !== undefined) ? override : this._hex;
    if (this.onApply) this.onApply(color || null);
  },
  open: function(e, currentColor, onApply) {
    if (!this.ctx) this.init();
    this.onApply = onApply;
    if (currentColor) {
      var hsv = hexToHsv(currentColor);
      this.hue = hsv.h; this.sat = hsv.s; this.val = hsv.v;
    } else {
      this.hue = 175; this.sat = 0.7; this.val = 0.75;
    }
    var slider = document.getElementById('color-popover-bright');
    if (slider) slider.value = Math.round(this.val * 100);
    this.refresh();
    this.el.classList.add('show');
    /* 定位到触发按钮附近，避免溢出视口 */
    var btn = e.currentTarget;
    var br = btn.getBoundingClientRect();
    var pr = this.el.getBoundingClientRect();
    var left = br.left;
    var top = br.bottom + 6;
    if (left + pr.width > window.innerWidth - 8) left = window.innerWidth - pr.width - 8;
    if (left < 8) left = 8;
    if (top + pr.height > window.innerHeight - 8) top = br.top - pr.height - 6;
    if (top < 8) top = 8;
    this.el.style.left = left + 'px';
    this.el.style.top = top + 'px';
  },
  hide: function() { if (this.el) this.el.classList.remove('show'); }
};

function hexToHsv(hex) {
  hex = (hex || '').replace('#', '');
  if (hex.length === 3) hex = hex.split('').map(function(c){ return c + c; }).join('');
  if (hex.length !== 6) return { h: 175, s: 0.7, v: 0.75 };
  var r = parseInt(hex.substr(0,2),16)/255;
  var g = parseInt(hex.substr(2,2),16)/255;
  var b = parseInt(hex.substr(4,2),16)/255;
  var max = Math.max(r,g,b), min = Math.min(r,g,b), d = max - min;
  var h = 0, s = max === 0 ? 0 : d / max, v = max;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  return { h: h, s: s, v: v };
}

function hsvToRgb(h, s, v) {
  h = (h % 360) / 60;
  var i = Math.floor(h), f = h - i;
  var p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f));
  var r, g, b;
  switch (i) {
    case 0: r = v; g = t; b = p; break;
    case 1: r = q; g = v; b = p; break;
    case 2: r = p; g = v; b = t; break;
    case 3: r = p; g = q; b = v; break;
    case 4: r = t; g = p; b = v; break;
    case 5: r = v; g = p; b = q; break;
    default: r = v; g = p; b = q;
  }
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}
function rgbToHex(r, g, b) {
  var h = function(n) { var s = n.toString(16); return s.length < 2 ? '0' + s : s; };
  return '#' + h(r) + h(g) + h(b);
}

function closeFolderCreatePopup() {
  FolderColorPopover.hide();
  document.getElementById('folder-create-overlay').classList.remove('show');
}

function backFolderCreateType() {
  document.getElementById('folder-create-step-type').style.display = 'flex';
  document.getElementById('folder-create-step-form').style.display = 'none';
}

function selectFolderCreateType(type) {
  state.folderCreateType = type;
  document.getElementById('folder-create-step-type').style.display = 'none';
  document.getElementById('folder-create-step-form').style.display = 'block';

  var parentLabel = document.getElementById('folder-create-parent-label');
  var parentSelect = document.getElementById('folder-create-parent-select');
  var nameLabel = document.getElementById('folder-create-name-label');

  if (type === 'sub') {
    var tops = getTopFolders();
    if (tops.length === 0) {
      showToast('请先创建一级文件夹', 'error');
      backFolderCreateType();
      return;
    }
    var html = '';
    tops.forEach(function(f) {
      html += '<option value="' + f.id + '">' + escapeHtml(f.name) + '</option>';
    });
    parentSelect.innerHTML = html;
    /* 若当前素材已归属某文件夹，默认选中其一级父级 */
    if (state.editingMaterial && state.editingMaterial.folderId) {
      var cur = state.folders.find(function(f) { return f.id === state.editingMaterial.folderId; });
      if (cur) parentSelect.value = cur.parentId || cur.id;
    }
    parentLabel.style.display = 'block';
    parentSelect.style.display = 'block';
    nameLabel.textContent = '子文件夹名称';
  } else {
    parentLabel.style.display = 'none';
    parentSelect.style.display = 'none';
    nameLabel.textContent = '文件夹名称';
  }
  document.getElementById('folder-create-input').focus();
}

function handleFolderCreateKeydown(e) {
  if (e.key === 'Enter') {
    e.preventDefault();
    confirmFolderCreate();
  } else if (e.key === 'Escape') {
    closeFolderCreatePopup();
  }
}

function confirmFolderCreate() {
  var input = document.getElementById('folder-create-input');
  var name = input.value.trim();
  if (!name) { showToast('请输入文件夹名称', 'error'); input.focus(); return; }

  var parentId = null;
  if (state.folderCreateType === 'sub') {
    parentId = document.getElementById('folder-create-parent-select').value || null;
    if (!parentId) { showToast('请选择所属一级文件夹', 'error'); return; }
  }

  /* 同一层级内查重 */
  var existing = state.folders.find(function(f) {
    return f.name === name && (f.parentId || null) === (parentId || null);
  });
  if (existing) {
    if (state.editingMaterial) state.editingMaterial.folderId = existing.id;
    renderModalFolderSelect(existing.id);
    closeFolderCreatePopup();
    showToast('文件夹已存在，已选中');
    return;
  }

  createFolder(name, function(folder) {
    if (state.editingMaterial) state.editingMaterial.folderId = folder.id;
    renderModalFolderSelect(folder.id);
  }, parentId, state.folderCreateColor);
  closeFolderCreatePopup();
}

function deleteFolder(id) {
  var folder = state.folders.find(function(f) { return f.id === id; });
  if (!folder) return;

  var childIds = getDescendantFolderIds(id);
  var isTop = !folder.parentId;
  var confirmMsg = (isTop && childIds.length > 0)
    ? '确定要删除文件夹「' + folder.name + '」及其 ' + childIds.length + ' 个子文件夹吗？其中的素材将移至"未分类"。'
    : '确定要删除文件夹「' + folder.name + '」吗？文件夹内的素材将移至"未分类"。';
  if (!confirm(confirmMsg)) return;

  var removeIds = [id].concat(childIds);
  state.materials.forEach(function(m) { if (removeIds.indexOf(m.folderId) > -1) m.folderId = null; });
  state.folders = state.folders.filter(function(f) { return removeIds.indexOf(f.id) === -1; });
  /* 清理展开状态 */
  state.expandedFolders = state.expandedFolders.filter(function(fid) { return removeIds.indexOf(fid) === -1; });

  if (removeIds.indexOf(state.currentFolderId) > -1) {
    state.currentView = 'all';
    state.currentFolderId = null;
    document.querySelectorAll('.nav-item').forEach(function(n) { n.classList.remove('active'); });
    document.querySelector('.nav-item[data-view="all"]').classList.add('active');
  }

  saveData();
  renderSidebar();
  renderContent();
  showToast('文件夹已删除', 'success');
}

/* ========== Paste & Edit Modal ========== */
function triggerPasteHint() {
  var hint = document.createElement('div');
  hint.className = 'paste-hint show';
  hint.innerHTML =
    '<svg width="16" height="16" viewBox="0 0 16 16" fill="none">' +
      '<rect x="3" y="2" width="10" height="12" rx="2" stroke="#fff" stroke-width="1.5"/>' +
      '<path d="M6 1H10V3H6V1Z" fill="#fff"/>' +
    '</svg>' +
    '按 Ctrl+V / Cmd+V 粘贴图片';
  document.body.appendChild(hint);
  setTimeout(function() {
    hint.style.opacity = '0';
    hint.style.transition = '0.3s';
    setTimeout(function() { hint.remove(); }, 300);
  }, 2500);
}

/* --- 上传按钮：打开文件选择器，支持单张与批量图片 --- */
function getUploadDestination() {
  return {
    folderId: state.currentView === 'folder' ? state.currentFolderId : null,
    tags: state.selectedTags.slice()
  };
}

function triggerGroupUpload() {
  var input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.multiple = true;
  input.onchange = function() {
    handleGroupFiles(Array.from(input.files || []));
  };
  input.click();
}

async function handleGroupFiles(files, destination) {
  if (!files.length) return;
  if (files.length < 2 || files.some(function(file) { return getKindFromFile(file) !== 'image'; })) {
    showToast('组图请选择至少两张图片', 'error');
    return;
  }
  destination = destination || getUploadDestination();
  var images = [], localFallback = false;
  var button = document.querySelector('.group-upload-btn');
  button.disabled = true;
  try {
    for (var i = 0; i < files.length; i++) {
      button.textContent = '上传 ' + (i + 1) + '/' + files.length;
      var result = isCosConfigured() ? await uploadImageToCos(files[i]) : null;
      if (!result || !result.url) {
        localFallback = localFallback || isCosConfigured();
        result = { url: await blobToDataURL(files[i]), thumb: null };
      }
      images.push({ url: result.url, thumb: result.thumb || null, name: files[i].name });
    }
    var material = {
      id: uid(), kind: 'image', image: images[0].url, url: images[0].url,
      thumb: images[0].thumb, images: images, tags: destination.tags,
      folderId: destination.folderId, description: '', favorite: false,
      annotations: [], createdAt: new Date().toISOString()
    };
    // 先确认本地可以保存整组，避免容量不足时显示虚假的成功状态。
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      materials: [material].concat(state.materials), folders: state.folders
    }));
    state.materials.unshift(material);
    saveData();
    rerenderAll();
    openEditModal(material.id, null, true);
    showToast(localFallback ? '组图已保存，部分图片暂存本地，云端上传失败' : '已添加组图，共 ' + images.length + ' 张', localFallback ? 'error' : 'success');
  } catch (err) {
    showToast('组图未保存：' + (err.name === 'QuotaExceededError' ? '浏览器空间不足，请配置云存储后重试' : '图片处理失败，请重试'), 'error');
  } finally {
    button.disabled = false;
    button.textContent = '组图上传';
  }
}

/* --- 组图粘贴模式：允许用户分多次、逐张粘贴后统一保存 --- */
var groupPasteSession = {
  active: false,
  files: [],
  previews: [],
  destination: null
};

function startGroupPasteMode() {
  if (groupPasteSession.active) {
    renderGroupPasteTray();
    return;
  }
  groupPasteSession.active = true;
  groupPasteSession.files = [];
  groupPasteSession.previews = [];
  groupPasteSession.destination = getUploadDestination();
  document.getElementById('group-paste-btn').classList.add('active');
  renderGroupPasteTray();
  showToast('组图粘贴模式已开启，请逐张复制并粘贴', 'info');
}

function addFilesToGroupPaste(files) {
  if (!groupPasteSession.active) return;
  files.forEach(function(file) {
    if (!file || getKindFromFile(file) !== 'image') return;
    groupPasteSession.files.push(file);
    groupPasteSession.previews.push(URL.createObjectURL(file));
  });
  renderGroupPasteTray();
  showToast('已收集 ' + groupPasteSession.files.length + ' 张图片', 'success');
}

function removeGroupPasteImage(index) {
  if (!groupPasteSession.active || !groupPasteSession.files[index]) return;
  URL.revokeObjectURL(groupPasteSession.previews[index]);
  groupPasteSession.files.splice(index, 1);
  groupPasteSession.previews.splice(index, 1);
  renderGroupPasteTray();
}

function renderGroupPasteTray() {
  var tray = document.getElementById('group-paste-tray');
  if (!groupPasteSession.active) {
    if (tray) tray.remove();
    return;
  }
  if (!tray) {
    tray = document.createElement('div');
    tray.id = 'group-paste-tray';
    tray.className = 'group-paste-tray';
    document.body.appendChild(tray);
  }
  var thumbs = groupPasteSession.previews.map(function(src, index) {
    return '<div class="group-paste-thumb"><img src="' + src + '" alt="第 ' + (index + 1) + ' 张">' +
      '<span>' + (index + 1) + '</span>' +
      '<button onclick="removeGroupPasteImage(' + index + ')" title="移除">×</button></div>';
  }).join('');
  tray.innerHTML =
    '<div class="group-paste-head"><strong>组图粘贴</strong><span>已收集 ' + groupPasteSession.files.length + ' 张</span></div>' +
    '<div class="group-paste-thumbs">' + (thumbs || '<div class="group-paste-empty">复制一张图片后按 Ctrl+V，可连续粘贴</div>') + '</div>' +
    '<div class="group-paste-actions"><button class="btn btn-secondary" onclick="cancelGroupPasteMode()">取消</button>' +
    '<button class="btn btn-primary" onclick="finishGroupPasteMode()" ' + (groupPasteSession.files.length < 2 ? 'disabled' : '') + '>完成组图</button></div>';
}

function cancelGroupPasteMode() {
  groupPasteSession.previews.forEach(function(src) { URL.revokeObjectURL(src); });
  groupPasteSession.active = false;
  groupPasteSession.files = [];
  groupPasteSession.previews = [];
  groupPasteSession.destination = null;
  var button = document.getElementById('group-paste-btn');
  if (button) button.classList.remove('active');
  renderGroupPasteTray();
}

async function finishGroupPasteMode() {
  if (groupPasteSession.files.length < 2) {
    showToast('至少粘贴两张图片才能创建组图', 'error');
    return;
  }
  var files = groupPasteSession.files.slice();
  var destination = groupPasteSession.destination;
  cancelGroupPasteMode();
  await handleGroupFiles(files, destination);
}

function triggerUploadFilePicker() {
  var input = document.getElementById('file-upload-input');
  if (!input) {
    input = document.createElement('input');
    input.type = 'file';
    input.id = 'file-upload-input';
    input.accept = 'image/*,video/*,application/pdf,.psd,.ai,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.txt,.zip,.mp4,.webm';
    input.multiple = true;            // 允许一次选多张，也允许选单张
    input.style.display = 'none';
    input.addEventListener('change', onUploadFilesSelected);
    document.body.appendChild(input);
  }
  input.value = '';                   // 重置，确保重复选同一文件也能触发
  input.click();
}

async function onUploadFilesSelected(e) {
  var files = Array.from(e.target.files || []);
  if (!files.length) return;
  e.target.value = '';                // 重置以便再次选择
  await handleBatchFiles(files);
}

/* 批量入库：支持图片 / 视频 / PDF / 其他格式。
   图片走 COS 图床 + 缩略图；其余格式走通用文件上传（需先配置云存储）。 */
async function handleBatchFiles(files) {
  var destination = getUploadDestination();
  var created = [];
  var duplicate = 0;        // 重复
  var uploadFailed = 0;     // 上传失败
  var skippedNonCloud = 0;  // 非图片但未配置云存储
  var firstFailErr = null;  // 记录第一个失败错误，用于 toast
  for (var i = 0; i < files.length; i++) {
    var file = files[i];
    if (!file) { uploadFailed++; continue; }

    var kind = getKindFromFile(file);
    var imageValue = null, thumbValue = null, fileUrl = null, ext = null, mime = null, size = null;

    if (kind === 'image') {
      if (!isCosConfigured()) {
        imageValue = await blobToDataURL(file);
      } else {
        if (i === 0) showToast('正在上传到云存储…', 'info');
        var res = await uploadImageToCos(file);   // File 即 Blob，可直接复用上传逻辑
        if (res && res.url) {
          imageValue = res.url;
          thumbValue = res.thumb || null;
        } else {
          imageValue = await blobToDataURL(file);
          showToast('云存储上传失败，已保存为本地数据', 'error');
        }
      }
    } else {
      /* 非图片：必须走云存储（本地 base64 会超出存储上限） */
      if (!isCosConfigured()) { skippedNonCloud++; continue; }
      if (i === 0) showToast('正在上传到云存储…', 'info');
      ext = getExtFromFile(file);
      mime = file.type || ('application/' + (ext === 'pdf' ? 'pdf' : 'octet-stream'));
      var fres = await uploadFileToCos(file, ext, mime);
      if (!fres || !fres.url) {
        uploadFailed++;
        if (!firstFailErr) firstFailErr = (fres && fres.error) || '上传返回空';
        continue;
      }
      fileUrl = fres.url;
      size = file.size || null;
    }

    var value = kind === 'image' ? imageValue : fileUrl;
    var existing = findDuplicate(value);
    if (existing) { duplicate++; continue; }      // 批量下去重静默跳过，避免弹窗刷屏

    var material = {
      id: uid(),
      kind: kind,
      image: kind === 'image' ? imageValue : fileUrl,
      url: kind === 'image' ? imageValue : fileUrl,
      thumb: thumbValue || null,
      ext: ext || (kind === 'image' ? getExtFromFile(file) : null),
      mimeType: mime || (kind === 'image' ? (file.type || 'image/png') : null),
      size: size || (kind === 'image' ? (file.size || null) : null),
      name: file.name || null,
      tags: destination.tags.slice(),
      description: '',
      folderId: destination.folderId,
      favorite: false,
      annotations: [],
      createdAt: new Date().toISOString()
    };
    state.materials.unshift(material);
    created.push(material);
  }

  if (created.length) {
    saveData();
    renderSidebar();
    renderContent();
    var msg = '已添加 ' + created.length + ' 个素材' +
              (duplicate ? '，跳过 ' + duplicate + ' 个重复文件' : '') +
              (uploadFailed ? '，' + uploadFailed + ' 个上传失败' : '') +
              (skippedNonCloud ? '，' + skippedNonCloud + ' 个非图片文件需先配置云存储' : '');
    showToast(msg, 'success');
    if (created.length === 1) {
      openEditModal(created[0].id, null, true);          // 单张=原粘贴行为：直接编辑
    } else {
      openBatchEditModal(created.map(function(m) { return m.id; }));  // 批量：统一编辑
    }
  } else if (duplicate || uploadFailed || skippedNonCloud) {
    var parts = [];
    if (duplicate) parts.push(duplicate + ' 个文件已存在');
    if (uploadFailed) parts.push(uploadFailed + ' 个上传失败' + (firstFailErr ? '（' + String(firstFailErr).slice(0, 60) + '）' : ''));
    if (skippedNonCloud) parts.push(skippedNonCloud + ' 个非图片文件需先配置云存储');
    showToast(parts.join('，') || '未添加任何素材', 'info');
  }
}

document.addEventListener('paste', function(e) {
  var items = (e.clipboardData && e.clipboardData.items) || [];
  var pastedImages = [];
  for (var i = 0; i < items.length; i++) {
    if (items[i].type.indexOf('image/') === 0) {
      var blob = items[i].getAsFile();
      if (blob) pastedImages.push(blob);
    }
  }
  if (!pastedImages.length) return;

  e.preventDefault();
  if (groupPasteSession.active) {
    addFilesToGroupPaste(pastedImages);
    return;
  }
  if (pastedImages.length > 1) {
    handleGroupFiles(pastedImages);
  } else {
    handleImagePaste(pastedImages[0]);
  }
});

async function handleImagePaste(blob) {
  var destination = getUploadDestination();
  // 先确定最终图片地址：已配置 COS 则上传得到 URL，否则转 base64
  var imageValue, thumbValue = null;
  if (isCosConfigured()) {
    showToast('正在上传到云存储…', 'info');
    var res = await uploadImageToCos(blob);
    if (res && res.url) {
      imageValue = res.url;
      thumbValue = res.thumb || null;
    } else {
      imageValue = await blobToDataURL(blob);
      showToast('云存储上传失败，已保存为本地数据', 'error');
    }
  } else {
    imageValue = await blobToDataURL(blob);
  }

  // 重复检测
  var existing = findDuplicate(imageValue);
  if (existing) {
    showDuplicateConfirm(existing, imageValue, destination);
    return;
  }

  // 立即创建素材并保存（即使不编辑、直接关闭弹窗也已保存到网站和存储桶）
  createMaterialAndEdit(imageValue, thumbValue, destination);
}

// 立即落库并打开编辑弹窗补充信息
function createMaterialAndEdit(imageValue, thumbValue, destination) {
  destination = destination || getUploadDestination();
  var material = {
    id: uid(),
    kind: 'image',
    image: imageValue,
    url: imageValue,
    thumb: thumbValue || null,
    tags: destination.tags.slice(),
    description: '',
    folderId: destination.folderId,
    favorite: false,
    annotations: [],
    createdAt: new Date().toISOString()
  };
  state.materials.unshift(material);
  saveData();
  renderSidebar();
  renderContent();
  openEditModal(material.id, null, true);
}

function findDuplicate(value) {
  if (!value) return null;
  for (var i = 0; i < state.materials.length; i++) {
    if (state.materials[i].image === value || state.materials[i].url === value) {
      return state.materials[i];
    }
  }
  return null;
}

function showDuplicateConfirm(existingMaterial, imageData, destination) {
  var overlay = document.createElement('div');
  overlay.className = 'modal-overlay show';
  overlay.style.zIndex = '11000';
  overlay.innerHTML =
    '<div class="modal-card" style="width: 480px; height: auto; max-height: 90vh; flex-direction: column; padding: 0;">' +
      '<div style="padding: 28px; text-align: center;">' +
        '<div style="width: 56px; height: 56px; margin: 0 auto 16px; background: #FFF3E0; border-radius: 50%; display: flex; align-items: center; justify-content: center;">' +
          '<svg width="28" height="28" viewBox="0 0 28 28" fill="none">' +
            '<path d="M14 3L25 22H3L14 3Z" stroke="#D4A574" stroke-width="2" stroke-linejoin="round"/>' +
            '<path d="M14 11V16M14 19V19.5" stroke="#D4A574" stroke-width="2" stroke-linecap="round"/>' +
          '</svg>' +
        '</div>' +
        '<div style="font-size: 18px; font-weight: 600; margin-bottom: 8px;">素材库中已有相同图片</div>' +
        '<div style="font-size: 14px; color: var(--text-secondary); line-height: 1.6; margin-bottom: 20px;">' +
          '这张图片已在素材库中' +
          (existingMaterial.tags && existingMaterial.tags.length > 0 ? '，标签：' + existingMaterial.tags.join(' ') : '') +
          '。是否仍然存入？' +
        '</div>' +
        '<div style="display: flex; gap: 12px; justify-content: center;">' +
          '<button class="btn btn-secondary" id="dup-cancel-btn">不存入</button>' +
          '<button class="btn btn-primary" id="dup-confirm-btn">仍然存入</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  document.body.appendChild(overlay);

  overlay.querySelector('#dup-cancel-btn').onclick = function() {
    overlay.remove();
    showToast('已取消');
  };
  overlay.querySelector('#dup-confirm-btn').onclick = function() {
    overlay.remove();
    createMaterialAndEdit(imageData, null, destination);
  };
  overlay.onclick = function(e) {
    if (e.target === overlay) overlay.remove();
  };
}

function openEditModal(materialId, imageData, freshPaste) {
  var material;
  state.isNewMaterial = false;
  if (materialId) {
    material = state.materials.find(function(m) { return m.id === materialId; });
    if (!material) return;
  } else {
    material = {
      id: uid(),
      image: imageData,
      tags: [],
      description: '',
      folderId: null,
      favorite: false,
      annotations: [],
      createdAt: new Date().toISOString()
    };
    state.isNewMaterial = true;
  }

  state.editingMaterial = material;
  state.editingImageOrder = material.images ? material.images.map(function(image) {
    return Object.assign({}, image);
  }) : null;
  state.editLove = material.favorite;

  var previewKind = getMaterialKind(material);
  var previewContainer = document.getElementById('image-preview-container');
  if (previewKind === 'image') {
    previewContainer.innerHTML = '<img id="modal-image" src="" alt="预览"><svg class="annotation-svg" id="annotation-svg" xmlns="http://www.w3.org/2000/svg"></svg>';
    document.getElementById('modal-image').src = material.image;
    document.getElementById('annotation-toolbar').classList.remove('show');
    var entryBtn = document.getElementById('annotate-btn');
    if (entryBtn) entryBtn.style.display = 'flex';
    document.getElementById('annotation-toggle-label').style.display = (material.annotations && material.annotations.length > 0) ? 'flex' : 'none';
    document.getElementById('annotation-visible').checked = true;
    renderAnnotations(material.annotations || []);
  } else {
    var epExt = getExtFromMaterial(material);
    previewContainer.innerHTML = '<div class="edit-file-preview kind-' + previewKind + '">' +
      '<div class="edit-file-icon">' + filePreviewIcon(previewKind) + '</div>' +
      '<div class="edit-file-ext">' + (epExt ? epExt.toUpperCase() : 'FILE') + '</div>' +
      '<div class="edit-file-name">' + escapeHtml(material.name || ('素材.' + epExt)) + '</div>' +
    '</div>';
    document.getElementById('annotation-toolbar').classList.remove('show');
    var entryBtn2 = document.getElementById('annotate-btn');
    if (entryBtn2) entryBtn2.style.display = 'none';
    document.getElementById('annotation-toggle-label').style.display = 'none';
  }

  // 新粘贴的图（已落库）标题显示「添加素材」，从详情进入的显示「编辑素材」
  document.querySelector('.modal-title').textContent = (materialId && !freshPaste) ? '编辑素材' : '添加素材';
  if (material.images && material.images.length > 1) {
    document.querySelector('.modal-title').textContent += ' · 组图 ' + material.images.length + ' 张';
  }

  renderTagInput(material.tags || []);
  document.getElementById('desc-input').value = material.description || '';
  var linkInput = document.getElementById('link-input');
  linkInput.value = material.linkUrl || '';
  linkInput.classList.remove('invalid');

  // 文件夹：层级下拉
  renderModalFolderSelect(material.folderId || null);

  updateLoveButton(document.getElementById('edit-love-btn'), state.editLove);

  document.getElementById('edit-modal').classList.add('show');
  renderEditGroupOrder();
}

function renderEditGroupOrder() {
  var old = document.getElementById('edit-group-order');
  if (old) old.remove();
  var images = state.editingImageOrder || [];
  if (images.length < 2) return;
  var strip = document.createElement('div');
  strip.id = 'edit-group-order';
  strip.className = 'edit-group-order';
  strip.innerHTML = images.map(function(image, index) {
    return '<div class="edit-group-item">' +
      '<img src="' + escapeHtml(image.thumb || image.url) + '" alt="第 ' + (index + 1) + ' 张">' +
      '<span>' + (index + 1) + '</span>' +
      '<div class="edit-group-move">' +
        '<button onclick="moveEditGroupImage(' + index + ',-1)" ' + (index === 0 ? 'disabled' : '') + ' title="前移">←</button>' +
        '<button onclick="moveEditGroupImage(' + index + ',1)" ' + (index === images.length - 1 ? 'disabled' : '') + ' title="后移">→</button>' +
      '</div></div>';
  }).join('');
  document.querySelector('.modal-left').appendChild(strip);
}

function moveEditGroupImage(index, delta) {
  var images = state.editingImageOrder;
  if (!images) return;
  var target = index + delta;
  if (target < 0 || target >= images.length) return;
  var moved = images.splice(index, 1)[0];
  images.splice(target, 0, moved);
  var preview = document.getElementById('modal-image');
  if (preview) preview.src = images[0].url;
  renderEditGroupOrder();
}

function closeModal() {
  state.pendingBlob = null;
  document.getElementById('edit-modal').classList.remove('show');
  state.editingMaterial = null;
  state.editingImageOrder = null;
  state.isNewMaterial = false;
  state.editLove = false;
  annotationState.annotations = [];
  annotationState.history = [];
  annotationState.redoStack = [];
  annotationState.currentTool = null;
  annotationState.isDrawing = false;
}

function saveMaterial() {
  if (!state.editingMaterial) return;
  var m = state.editingMaterial;

  // 若编辑弹窗中勾选了加入最爱，且当前不是 favorite，且已满 10 张，先走替换流程
  if (state.editLove && !m.favorite) {
    var currentFavorites = state.materials.filter(function(x) { return x.favorite; });
    if (currentFavorites.length >= 10) {
      showReplaceFavoriteModal(m.id, function() {
        doSaveMaterial();
      });
      return;
    }
  }

  doSaveMaterial();
}

function doSaveMaterial() {
  if (!state.editingMaterial) return;
  var m = state.editingMaterial;
  m.tags = getCurrentTags();
  m.description = document.getElementById('desc-input').value.trim();
  var linkInput = document.getElementById('link-input');
  var rawLink = linkInput.value.trim();
  var normalizedLink = normalizeExternalLink(rawLink);
  if (rawLink && !normalizedLink) {
    linkInput.classList.add('invalid');
    linkInput.focus();
    showToast('请输入有效的网址，例如 https://example.com', 'error');
    return;
  }
  linkInput.classList.remove('invalid');
  m.linkUrl = normalizedLink || '';
  // folderId 已在 renderModalFolderSelect / onModalFolderSelectChange 中更新到 m.folderId
  m.favorite = state.editLove;
  if (state.editingImageOrder && state.editingImageOrder.length > 1) {
    m.images = state.editingImageOrder.map(function(image) { return Object.assign({}, image); });
    m.image = m.images[0].url;
    m.url = m.images[0].url;
    m.thumb = m.images[0].thumb || null;
  }
  if (annotationState.annotations.length > 0) {
    m.annotations = annotationState.annotations.slice();
  }

  if (state.isNewMaterial) {
    state.materials.unshift(m);
  }
  state.isNewMaterial = false;
  saveData();
  renderSidebar();
  renderContent();
  closeModal();
  showToast('已保存', 'success');
}

/* ========== 批量编辑弹窗（多张上传后统一设置标签/描述/文件夹/最爱） ========== */
function renderBatchTagInput(tags) {
  var area = document.getElementById('batch-tag-pills-area');
  area.innerHTML = '';
  tags.forEach(function(tag) {
    var pill = document.createElement('div');
    pill.className = 'tag-pill';
    pill.innerHTML = escapeHtml(tag) +
      '<span class="tag-remove" onclick="removeTagPill(this)">' +
        '<svg width="10" height="10" viewBox="0 0 10 10" fill="none">' +
          '<path d="M2 2L8 8M8 2L2 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>' +
        '</svg>' +
      '</span>';
    area.appendChild(pill);
  });
}

function handleBatchTagInput(e) {
  if (e.key === 'Enter' && e.target.value.trim()) {
    e.preventDefault();
    var tag = e.target.value.trim().toLowerCase();
    var currentTags = getCurrentBatchTags();
    if (currentTags.indexOf(tag) === -1) {
      currentTags.push(tag);
      renderBatchTagInput(currentTags);
    }
    e.target.value = '';
  } else if (e.key === 'Backspace' && !e.target.value) {
    var area = document.getElementById('batch-tag-pills-area');
    var pills = area.querySelectorAll('.tag-pill');
    if (pills.length) pills[pills.length - 1].remove();
  }
}

function getCurrentBatchTags() {
  var tags = [];
  document.querySelectorAll('#batch-tag-pills-area .tag-pill').forEach(function(pill) {
    var text = pill.childNodes[0] ? pill.childNodes[0].textContent.trim() : '';
    if (text) tags.push(text);
  });
  return tags;
}

function renderBatchFolderSelect(selectedId) {
  var sel = document.getElementById('batch-folder-select');
  if (!sel) return;
  var html = '<option value="">未分类</option>';
  getTopFolders().forEach(function(f) {
    var sTop = (f.id === selectedId) ? ' selected' : '';
    html += '<option value="' + f.id + '"' + sTop + '>' + escapeHtml(f.name) + '</option>';
    getChildFolders(f.id).forEach(function(c) {
      var sSub = (c.id === selectedId) ? ' selected' : '';
      html += '<option value="' + c.id + '"' + sSub + '>\u2003\u2514 ' + escapeHtml(c.name) + '</option>';
    });
  });
  sel.innerHTML = html;
}

function onBatchFolderSelectChange(value) {
  state.batchFolderId = value || null;
}

function openBatchEditModal(ids) {
  if (!ids || !ids.length) return;
  state.batchEditIds = ids.slice();
  var first = state.materials.find(function(m) { return m.id === ids[0]; });
  state.batchFolderId = first ? first.folderId : null;
  document.getElementById('batch-modal-title').textContent = '批量编辑 ' + ids.length + ' 张素材';
  document.getElementById('batch-save-btn').textContent = '应用到 ' + ids.length + ' 张';

  // 缩略图预览条
  var thumbs = document.getElementById('batch-thumbs');
  thumbs.innerHTML = '';
  ids.forEach(function(id) {
    var m = state.materials.find(function(x) { return x.id === id; });
    if (!m) return;
    var div = document.createElement('div');
    div.className = 'batch-thumb';
    div.innerHTML = (getMaterialKind(m) === 'image')
      ? '<img src="' + (m.thumb || getMaterialUrl(m)) + '" alt="" loading="lazy">'
      : filePreviewHtml(m);
    thumbs.appendChild(div);
  });

  renderBatchTagInput(first ? first.tags : []);
  document.getElementById('batch-desc-input').value = '';
  renderBatchFolderSelect(state.batchFolderId);
  document.getElementById('batch-love').checked = false;
  document.getElementById('batch-edit-modal').classList.add('show');
}

function closeBatchEditModal() {
  document.getElementById('batch-edit-modal').classList.remove('show');
  state.batchEditIds = null;
  state.batchFolderId = null;
}

function saveBatchEdit() {
  if (!state.batchEditIds || !state.batchEditIds.length) { closeBatchEditModal(); return; }
  var tags = getCurrentBatchTags();
  var desc = document.getElementById('batch-desc-input').value.trim();
  var folderId = state.batchFolderId || null;
  var love = document.getElementById('batch-love').checked;
  var favCount = state.materials.filter(function(m) { return m.favorite; }).length;

  state.batchEditIds.forEach(function(id) {
    var m = state.materials.find(function(x) { return x.id === id; });
    if (!m) return;
    m.tags = tags.slice();          // 批量设定：覆盖为统一标签
    m.description = desc;
    m.folderId = folderId;
    if (love && favCount < 10) { m.favorite = true; favCount++; }  // 受 10 张上限约束
  });

  saveData();
  renderSidebar();
  renderContent();
  closeBatchEditModal();
  showToast('已批量更新 ' + state.batchEditIds.length + ' 张素材', 'success');
}

/* ========== Tag Input ========== */
function renderTagInput(tags) {
  var area = document.getElementById('tag-pills-area');
  area.innerHTML = '';
  tags.forEach(function(tag) {
    var pill = document.createElement('div');
    pill.className = 'tag-pill';
    pill.innerHTML = escapeHtml(tag) +
      '<span class="tag-remove" onclick="removeTagPill(this)">' +
        '<svg width="10" height="10" viewBox="0 0 10 10" fill="none">' +
          '<path d="M2 2L8 8M8 2L2 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>' +
        '</svg>' +
      '</span>';
    area.appendChild(pill);
  });
}

function getCurrentTags() {
  var tags = [];
  document.querySelectorAll('#tag-pills-area .tag-pill').forEach(function(pill) {
    var text = pill.childNodes[0] ? pill.childNodes[0].textContent.trim() : '';
    if (text) tags.push(text);
  });
  return tags;
}

function handleTagInput(e) {
  if (e.key === 'Enter' && e.target.value.trim()) {
    e.preventDefault();
    var tag = e.target.value.trim().toLowerCase();
    var currentTags = getCurrentTags();
    if (currentTags.indexOf(tag) === -1) {
      currentTags.push(tag);
      renderTagInput(currentTags);
    }
    e.target.value = '';
  } else if (e.key === 'Backspace' && !e.target.value) {
    var pills = document.querySelectorAll('#tag-pills-area .tag-pill');
    if (pills.length > 0) {
      pills[pills.length - 1].remove();
    }
  }
}

function removeTagPill(el) {
  el.closest('.tag-pill').remove();
}

function toggleTagDropdown(e) {
  e && e.stopPropagation();
  var dropdown = document.getElementById('tag-dropdown');
  if (dropdown.classList.contains('show')) {
    hideTagDropdown();
  } else {
    showTagDropdown();
  }
}

function showTagDropdown() {
  var dropdown = document.getElementById('tag-dropdown');
  var currentTags = getCurrentTags();
  var allTags = collectAllTags();
  var available = allTags.filter(function(t) { return currentTags.indexOf(t) === -1; });

  dropdown.innerHTML = '';
  if (available.length === 0) {
    var empty = document.createElement('div');
    empty.className = 'tag-dropdown-item disabled';
    empty.textContent = '暂无可用标签';
    dropdown.appendChild(empty);
  } else {
    available.forEach(function(tag) {
      var item = document.createElement('div');
      item.className = 'tag-dropdown-item';
      item.textContent = tag;
      item.dataset.tag = tag;
      item.onclick = function(e) {
        e.stopPropagation();
        selectExistingTag(tag);
      };
      dropdown.appendChild(item);
    });
  }
  dropdown.classList.add('show');
  document.addEventListener('click', hideTagDropdownOnClickOutside);
}

function hideTagDropdown() {
  var dropdown = document.getElementById('tag-dropdown');
  dropdown.classList.remove('show');
  document.removeEventListener('click', hideTagDropdownOnClickOutside);
}

function hideTagDropdownOnClickOutside(e) {
  var dropdown = document.getElementById('tag-dropdown');
  var btn = document.getElementById('tag-add-btn');
  if (!dropdown.contains(e.target) && e.target !== btn && !btn.contains(e.target)) {
    hideTagDropdown();
  }
}

function selectExistingTag(tag) {
  var currentTags = getCurrentTags();
  if (currentTags.indexOf(tag) === -1) {
    currentTags.push(tag);
    renderTagInput(currentTags);
  }
  hideTagDropdown();
}

function collectAllTags() {
  var tagMap = {};
  state.materials.forEach(function(m) {
    (m.tags || []).forEach(function(t) {
      tagMap[t.toLowerCase()] = true;
    });
  });
  return Object.keys(tagMap).sort();
}

/* ========== Annotation System ========== */
var annotationState = {
  currentTool: null,
  currentColor: '#E0524D',
  annotations: [],
  history: [],
  redoStack: [],
  isDrawing: false,
  startX: 0,
  startY: 0,
  currentElement: null,
  visible: true
};

function toggleAnnotationMode(enable) {
  var toolbar = document.getElementById('annotation-toolbar');
  var entryBtn = document.getElementById('annotate-btn');
  var svg = document.getElementById('annotation-svg');
  var toggleLabel = document.getElementById('annotation-toggle-label');

  if (enable) {
    toolbar.classList.add('show');
    if (entryBtn) entryBtn.style.display = 'none';
    svg.classList.add('editing');
    positionAnnotationSvg();
    selectAnnotationTool('arrow');
    showToast('标注模式已开启');
  } else {
    toolbar.classList.remove('show');
    if (entryBtn) entryBtn.style.display = 'flex';
    svg.classList.remove('editing');
    annotationState.currentTool = null;
    document.querySelectorAll('.tool-btn[data-tool]').forEach(function(b) { b.classList.remove('active'); });
    if (annotationState.annotations.length > 0) {
      toggleLabel.style.display = 'flex';
    }
  }
}

function positionAnnotationSvg() {
  var img = document.getElementById('modal-image');
  var svg = document.getElementById('annotation-svg');
  var imgRect = img.getBoundingClientRect();
  var container = document.getElementById('image-preview-container');
  var containerRect = container.getBoundingClientRect();

  svg.style.left = (imgRect.left - containerRect.left) + 'px';
  svg.style.top = (imgRect.top - containerRect.top) + 'px';
  svg.setAttribute('width', imgRect.width);
  svg.setAttribute('height', imgRect.height);
  svg.setAttribute('viewBox', '0 0 ' + img.naturalWidth + ' ' + img.naturalHeight);
}

function selectAnnotationTool(tool) {
  annotationState.currentTool = tool;
  document.querySelectorAll('.tool-btn[data-tool]').forEach(function(b) { b.classList.remove('active'); });
  var btn = document.querySelector('.tool-btn[data-tool="' + tool + '"]');
  if (btn) btn.classList.add('active');
}

function selectColor(el) {
  document.querySelectorAll('.color-dot').forEach(function(d) { d.classList.remove('active'); });
  el.classList.add('active');
  annotationState.currentColor = el.dataset.color;
}

function renderAnnotations(annotations) {
  var svg = document.getElementById('annotation-svg');
  svg.innerHTML = '';
  annotations.forEach(function(ann) {
    var el = createAnnotationElement(ann);
    if (el) svg.appendChild(el);
  });
  annotationState.annotations = annotations.slice();
  annotationState.history = JSON.parse(JSON.stringify(annotations));
  annotationState.redoStack = [];
}

function createAnnotationElement(ann) {
  var ns = 'http://www.w3.org/2000/svg';
  var el;

  switch(ann.type) {
    case 'arrow':
      el = document.createElementNS(ns, 'line');
      el.setAttribute('x1', ann.x1);
      el.setAttribute('y1', ann.y1);
      el.setAttribute('x2', ann.x2);
      el.setAttribute('y2', ann.y2);
      el.setAttribute('stroke', ann.color);
      el.setAttribute('stroke-width', ann.strokeWidth || 2);
      el.setAttribute('stroke-linecap', 'round');
      ensureArrowhead(ann.color);
      el.setAttribute('marker-end', 'url(#arrowhead-' + ann.color.replace('#','') + ')');
      break;

    case 'rect':
      el = document.createElementNS(ns, 'rect');
      el.setAttribute('x', ann.x);
      el.setAttribute('y', ann.y);
      el.setAttribute('width', ann.w);
      el.setAttribute('height', ann.h);
      el.setAttribute('fill', 'none');
      el.setAttribute('stroke', ann.color);
      el.setAttribute('stroke-width', ann.strokeWidth || 2);
      el.setAttribute('rx', '2');
      break;

    case 'text':
      el = document.createElementNS(ns, 'g');
      var text = document.createElementNS(ns, 'text');
      text.setAttribute('x', ann.x);
      text.setAttribute('y', ann.y);
      text.setAttribute('fill', ann.color);
      text.setAttribute('font-size', ann.fontSize || 16);
      text.setAttribute('font-family', 'Inter, sans-serif');
      text.setAttribute('font-weight', '600');
      text.textContent = ann.content;
      var bg = document.createElementNS(ns, 'rect');
      var padding = 6;
      var textWidth = (ann.content.length * (ann.fontSize || 16) * 0.6) + padding * 2;
      var textHeight = (ann.fontSize || 16) + padding * 2;
      bg.setAttribute('x', ann.x - padding);
      bg.setAttribute('y', ann.y - (ann.fontSize || 16) + 2);
      bg.setAttribute('width', textWidth);
      bg.setAttribute('height', textHeight);
      bg.setAttribute('fill', 'rgba(255,255,255,0.9)');
      bg.setAttribute('rx', '4');
      el.appendChild(bg);
      el.appendChild(text);
      break;

    case 'pen':
      el = document.createElementNS(ns, 'path');
      el.setAttribute('d', ann.path);
      el.setAttribute('fill', 'none');
      el.setAttribute('stroke', ann.color);
      el.setAttribute('stroke-width', ann.strokeWidth || 2);
      el.setAttribute('stroke-linecap', 'round');
      el.setAttribute('stroke-linejoin', 'round');
      break;
  }

  return el;
}

function ensureArrowhead(color) {
  var svg = document.getElementById('annotation-svg');
  var id = 'arrowhead-' + color.replace('#','');
  if (svg.querySelector('#' + id)) return;

  var ns = 'http://www.w3.org/2000/svg';
  var defs = svg.querySelector('defs');
  if (!defs) {
    defs = document.createElementNS(ns, 'defs');
    svg.insertBefore(defs, svg.firstChild);
  }

  var marker = document.createElementNS(ns, 'marker');
  marker.setAttribute('id', id);
  marker.setAttribute('markerWidth', '10');
  marker.setAttribute('markerHeight', '10');
  marker.setAttribute('refX', '8');
  marker.setAttribute('refY', '3');
  marker.setAttribute('orient', 'auto');

  var path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M0,0 L0,6 L8,3 z');
  path.setAttribute('fill', color);

  marker.appendChild(path);
  defs.appendChild(marker);
}

/* Annotation drawing handlers */
var svgEl = document.getElementById('annotation-svg');

svgEl.addEventListener('mousedown', function(e) {
  if (!annotationState.currentTool) return;
  if (annotationState.currentTool === 'text') {
    handleTextAnnotation(e);
    return;
  }

  annotationState.isDrawing = true;
  var pt = getSvgPoint(e);
  annotationState.startX = pt.x;
  annotationState.startY = pt.y;

  annotationState.currentElement = createAnnotationElement({
    type: annotationState.currentTool,
    color: annotationState.currentColor,
    strokeWidth: 2,
    x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y,
    x: pt.x, y: pt.y, w: 0, h: 0,
    path: 'M' + pt.x + ',' + pt.y
  });

  if (annotationState.currentTool === 'arrow') {
    ensureArrowhead(annotationState.currentColor);
  }

  svgEl.appendChild(annotationState.currentElement);
});

svgEl.addEventListener('mousemove', function(e) {
  if (!annotationState.isDrawing || !annotationState.currentElement) return;
  var pt = getSvgPoint(e);

  if (annotationState.currentTool === 'arrow') {
    annotationState.currentElement.setAttribute('x2', pt.x);
    annotationState.currentElement.setAttribute('y2', pt.y);
  } else if (annotationState.currentTool === 'rect') {
    var x = Math.min(annotationState.startX, pt.x);
    var y = Math.min(annotationState.startY, pt.y);
    var w = Math.abs(pt.x - annotationState.startX);
    var h = Math.abs(pt.y - annotationState.startY);
    annotationState.currentElement.setAttribute('x', x);
    annotationState.currentElement.setAttribute('y', y);
    annotationState.currentElement.setAttribute('width', w);
    annotationState.currentElement.setAttribute('height', h);
  } else if (annotationState.currentTool === 'pen') {
    var d = annotationState.currentElement.getAttribute('d');
    annotationState.currentElement.setAttribute('d', d + ' L' + pt.x + ',' + pt.y);
  }
});

svgEl.addEventListener('mouseup', function(e) {
  if (!annotationState.isDrawing) return;
  annotationState.isDrawing = false;

  var pt = getSvgPoint(e);
  var ann = {
    id: uid(),
    type: annotationState.currentTool,
    color: annotationState.currentColor,
    strokeWidth: 2,
    createdAt: new Date().toISOString()
  };

  if (annotationState.currentTool === 'arrow') {
    ann.x1 = annotationState.startX;
    ann.y1 = annotationState.startY;
    ann.x2 = pt.x;
    ann.y2 = pt.y;
    if (Math.abs(ann.x2 - ann.x1) < 5 && Math.abs(ann.y2 - ann.y1) < 5) {
      annotationState.currentElement.remove();
      annotationState.currentElement = null;
      return;
    }
  } else if (annotationState.currentTool === 'rect') {
    ann.x = Math.min(annotationState.startX, pt.x);
    ann.y = Math.min(annotationState.startY, pt.y);
    ann.w = Math.abs(pt.x - annotationState.startX);
    ann.h = Math.abs(pt.y - annotationState.startY);
    if (ann.w < 5 || ann.h < 5) {
      annotationState.currentElement.remove();
      annotationState.currentElement = null;
      return;
    }
  } else if (annotationState.currentTool === 'pen') {
    ann.path = annotationState.currentElement.getAttribute('d');
  }

  annotationState.annotations.push(ann);
  annotationState.history = JSON.parse(JSON.stringify(annotationState.annotations));
  annotationState.redoStack = [];
  annotationState.currentElement = null;
});

function getSvgPoint(e) {
  var pt = svgEl.createSVGPoint();
  pt.x = e.clientX;
  pt.y = e.clientY;
  return pt.matrixTransform(svgEl.getScreenCTM().inverse());
}

function handleTextAnnotation(e) {
  var pt = getSvgPoint(e);
  var container = document.getElementById('image-preview-container');

  var input = document.createElement('input');
  input.type = 'text';
  input.className = 'text-annotation-input';
  input.placeholder = '输入文字…';

  var img = document.getElementById('modal-image');
  var imgRect = img.getBoundingClientRect();
  var containerRect = container.getBoundingClientRect();

  var screenX = imgRect.left - containerRect.left + pt.x * (imgRect.width / img.naturalWidth);
  var screenY = imgRect.top - containerRect.top + pt.y * (imgRect.height / img.naturalHeight);

  input.style.left = screenX + 'px';
  input.style.top = (screenY - 14) + 'px';
  input.style.color = annotationState.currentColor;
  input.style.borderColor = annotationState.currentColor;

  container.appendChild(input);
  input.focus();

  var commit = function() {
    var text = input.value.trim();
    if (text) {
      var ann = {
        id: uid(),
        type: 'text',
        color: annotationState.currentColor,
        fontSize: 16,
        content: text,
        x: pt.x,
        y: pt.y,
        createdAt: new Date().toISOString()
      };
      annotationState.annotations.push(ann);
      annotationState.history = JSON.parse(JSON.stringify(annotationState.annotations));
      annotationState.redoStack = [];
      renderAnnotations(annotationState.annotations);
    }
    input.remove();
  };

  input.onkeydown = function(ev) {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      commit();
    } else if (ev.key === 'Escape') {
      input.remove();
    }
  };
  input.onblur = commit;
}

function undoAnnotation() {
  if (annotationState.annotations.length === 0) return;
  var removed = annotationState.annotations.pop();
  annotationState.redoStack.push(removed);
  annotationState.history = JSON.parse(JSON.stringify(annotationState.annotations));
  renderAnnotations(annotationState.annotations);
}

function redoAnnotation() {
  if (annotationState.redoStack.length === 0) return;
  var restored = annotationState.redoStack.pop();
  annotationState.annotations.push(restored);
  annotationState.history = JSON.parse(JSON.stringify(annotationState.annotations));
  renderAnnotations(annotationState.annotations);
}

function clearAnnotations() {
  if (annotationState.annotations.length === 0) return;
  if (!confirm('确定要清除所有标注吗？')) return;
  annotationState.redoStack = annotationState.annotations.slice();
  annotationState.annotations = [];
  annotationState.history = [];
  renderAnnotations([]);
  showToast('已清除所有标注');
}

function toggleAnnotationVisibility(visible) {
  var svg = document.getElementById('annotation-svg');
  svg.style.display = visible ? 'block' : 'none';
  annotationState.visible = visible;
}

/* ========== Detail Modal ========== */
function openDetail(id, imageIndex) {
  var m = state.materials.find(function(x) { return x.id === id; });
  if (!m) return;

  var group = m.images || [];
  imageIndex = Math.max(0, Math.min(Number(imageIndex) || 0, Math.max(0, group.length - 1)));
  var selectedImage = group[imageIndex];
  state.detailImageIndex = imageIndex;

  state.detailMaterialId = id;
  var viewport = document.getElementById('detail-image-viewport');
  var zoomToolbar = document.getElementById('detail-zoom-toolbar');
  var annToggle = document.getElementById('detail-annotation-toggle');
  var kind = getMaterialKind(m);
  var url = selectedImage ? selectedImage.url : getMaterialUrl(m);

  updateLoveButton(document.getElementById('detail-love-btn'), m.favorite);
  document.getElementById('detail-link-btn').style.display = m.linkUrl ? '' : 'none';

  if (kind === 'image') {
    /* 还原图片视口（含标注 SVG） */
    viewport.innerHTML = '<img id="detail-image" src="" alt="素材详情" draggable="false">' +
      '<svg class="annotation-svg" id="detail-annotation-svg" xmlns="http://www.w3.org/2000/svg"></svg>';
    zoomToolbar.style.display = '';
    var img = document.getElementById('detail-image');
    img.src = url;

    var hasAnnotations = imageIndex === 0 && m.annotations && m.annotations.length > 0;
    annToggle.style.display = hasAnnotations ? 'flex' : 'none';
    document.getElementById('detail-annotation-visible').checked = true;

    var detailSvg = document.getElementById('detail-annotation-svg');
    detailSvg.innerHTML = '';
    detailSvg.style.display = 'block';

    if (hasAnnotations) {
      var renderDetailAnnotations = function() {
        var imgRect = img.getBoundingClientRect();
        var container = img.parentElement;
        var containerRect = container.getBoundingClientRect();
        detailSvg.style.left = (imgRect.left - containerRect.left) + 'px';
        detailSvg.style.top = (imgRect.top - containerRect.top) + 'px';
        detailSvg.setAttribute('width', imgRect.width);
        detailSvg.setAttribute('height', imgRect.height);
        detailSvg.setAttribute('viewBox', '0 0 ' + img.naturalWidth + ' ' + img.naturalHeight);
        detailSvg.innerHTML = '';
        m.annotations.forEach(function(ann) {
          var el = createAnnotationElement(ann);
          if (el) detailSvg.appendChild(el);
        });
      };
      setTimeout(renderDetailAnnotations, 100);
    }
  } else {
    /* 非图片：隐藏缩放工具栏与标注开关，按类型渲染预览 */
    annToggle.style.display = 'none';
    zoomToolbar.style.display = 'none';
    if (kind === 'video') {
      viewport.innerHTML = '<video class="detail-media" src="' + url + '" controls preload="metadata"></video>';
    } else if (kind === 'pdf') {
      /* 用 pdf.js 渲染第一页到 Canvas，避免 iframe 黑屏/下载问题 */
      viewport.innerHTML = '<div class="detail-media-loading">PDF 加载中…</div>';
      renderPdfFirstPage(url, function(dataUrl) {
        viewport.innerHTML = '<div class="detail-pdf-canvas-wrap"><img class="detail-media" src="' + dataUrl + '" alt="PDF 预览"></div>';
      }, function() {
        // 渲染失败给出下载入口，避免空白
        viewport.innerHTML =
          '<div class="detail-file-preview kind-pdf">' +
            '<div class="detail-file-icon">' + filePreviewIcon('pdf') + '</div>' +
            '<div class="detail-file-name">PDF 预览失败</div>' +
            '<button class="btn btn-primary detail-file-download" onclick="downloadMaterial(\'' + m.id + '\')">下载文件</button>' +
          '</div>';
      });
    } else {
      var ext = getExtFromMaterial(m);
      viewport.innerHTML =
        '<div class="detail-file-preview kind-' + kind + '">' +
          '<div class="detail-file-icon">' + filePreviewIcon(kind) + '</div>' +
          '<div class="detail-file-name">' + escapeHtml(m.name || ('素材.' + ext)) + '</div>' +
          '<div class="detail-file-ext">' + (ext ? ext.toUpperCase() : 'FILE') +
            (m.size ? ' · ' + formatFileSize(m.size) : '') + '</div>' +
          '<button class="btn btn-primary detail-file-download" onclick="downloadMaterial(\'' + m.id + '\')">下载文件</button>' +
        '</div>';
    }
  }

  var infoSide = document.getElementById('detail-info-content');
  var folder = state.folders.find(function(f) { return f.id === m.folderId; });
  var typeLabel = { image: '图片', video: '视频', pdf: 'PDF 文档', other: '其他文件' }[kind] || '文件';
  infoSide.innerHTML =
    (kind !== 'image' ?
      '<div class="detail-info-section">' +
        '<div class="detail-info-label">类型</div>' +
        '<div class="detail-info-value">' + typeLabel + '</div>' +
      '</div>' +
      (m.size ? '<div class="detail-info-section">' +
        '<div class="detail-info-label">大小</div>' +
        '<div class="detail-info-value">' + formatFileSize(m.size) + '</div>' +
      '</div>' : '')
      : '') +
    '<div class="detail-info-section">' +
      '<div class="detail-info-label">标签</div>' +
      '<div class="detail-tags">' +
        ((m.tags || []).length > 0
          ? m.tags.map(function(t) { return '<span class="detail-tag">' + escapeHtml(t) + '</span>'; }).join('')
          : '<span style="color:var(--text-placeholder); font-size:13px;">无标签</span>') +
      '</div>' +
    '</div>' +
    '<div class="detail-info-section">' +
      '<div class="detail-info-label">描述</div>' +
      '<div class="detail-info-value">' + escapeHtml(m.description || '无描述') + '</div>' +
    '</div>' +
    (m.linkUrl ? '<div class="detail-info-section">' +
      '<div class="detail-info-label">链接</div>' +
      '<a class="detail-link-value" href="' + escapeHtml(m.linkUrl) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(m.linkUrl) + '</a>' +
    '</div>' : '') +
    '<div class="detail-info-section">' +
      '<div class="detail-info-label">文件夹</div>' +
      '<div class="detail-folder">' +
        (folder
          ? '<div class="folder-dot" style="background:' + (folder.color || '#C8C8C8') + '"></div><span>' + folderPathLabel(folder) + '</span>'
          : '<span style="color:var(--text-placeholder);">未分类</span>') +
      '</div>' +
    '</div>' +
    '<div class="detail-info-section">' +
      '<div class="detail-info-label">收集时间</div>' +
      '<div class="detail-date">' + new Date(m.createdAt).toLocaleString('zh-CN') + '</div>' +
    '</div>' +
    (kind === 'image' && m.annotations && m.annotations.length > 0 ?
      '<div class="detail-info-section">' +
        '<div class="detail-info-label">标注</div>' +
        '<div class="detail-info-value" style="color: var(--primary);">' + m.annotations.length + ' 条标注</div>' +
      '</div>' : '');

  document.getElementById('detail-modal').classList.add('show');

  var oldGroupNav = document.getElementById('group-nav');
  if (oldGroupNav) oldGroupNav.remove();
  if (group.length > 1) {
    var nav = document.createElement('div');
    nav.id = 'group-nav';
    nav.className = 'group-nav';
    var previous = document.createElement('button');
    previous.className = 'group-nav-arrow';
    previous.textContent = '‹';
    previous.title = '上一张';
    previous.disabled = imageIndex === 0;
    previous.onclick = function() { openDetail(id, imageIndex - 1); };
    var counter = document.createElement('span');
    counter.className = 'group-nav-counter';
    counter.textContent = (imageIndex + 1) + ' / ' + group.length;
    var thumbs = document.createElement('div');
    thumbs.className = 'group-nav-thumbs';
    group.forEach(function(image, index) {
      var thumb = document.createElement('button');
      thumb.className = 'group-nav-thumb' + (index === imageIndex ? ' active' : '');
      thumb.title = '查看第 ' + (index + 1) + ' 张';
      thumb.innerHTML = '<img src="' + escapeHtml(image.thumb || image.url) + '" alt="第 ' + (index + 1) + ' 张">';
      thumb.onclick = function() { openDetail(id, index); };
      thumbs.appendChild(thumb);
    });
    var next = document.createElement('button');
    next.className = 'group-nav-arrow';
    next.textContent = '›';
    next.title = '下一张';
    next.disabled = imageIndex === group.length - 1;
    next.onclick = function() { openDetail(id, imageIndex + 1); };
    nav.append(previous, thumbs, counter, next);
    document.getElementById('detail-image-side').appendChild(nav);
  }

  // 必须在弹窗显示后初始化缩放：弹窗隐藏时视口尺寸为 0，会导致图片宽度算成 0px 而不可见
  if (kind === 'image') setupDetailZoom();
}

function closeDetailModal() {
  document.getElementById('detail-modal').classList.remove('show');
  state.detailMaterialId = null;
}

/* ========== 详情图片缩放 / 拖拽查看 ========== */
var detailZoomState = {
  scale: 1,          // 当前缩放倍数
  baseWidth: 0,      // 适应窗口时图片显示宽度（scale=1 基准）
  naturalWidth: 0,   // 原图像素宽度
  tx: 0, ty: 0,      // 平移偏移
  minScale: 0.1,
  maxScale: 2,       // 初始占位；实际在 init() 中按「原图像素尺寸 200%」计算赋值
  dragging: false,
  startX: 0, startY: 0,
  bound: false
};

function setupDetailZoom() {
  var viewport = document.getElementById('detail-image-viewport');
  var img = document.getElementById('detail-image');
  if (!viewport || !img) return;

  // 重置状态
  detailZoomState.scale = 1;
  detailZoomState.tx = 0;
  detailZoomState.ty = 0;

  var init = function() {
    // 弹窗若尚未完成布局（视口尺寸为 0），下一帧重试，避免图片宽度被算成 0
    if (!viewport.clientWidth || !viewport.clientHeight) {
      requestAnimationFrame(init);
      return;
    }
    detailZoomState.naturalWidth = img.naturalWidth || 1;
    // 计算「适应窗口」时图片的实际显示宽度作为 scale=1 的基准
    var vpW = viewport.clientWidth;
    var vpH = viewport.clientHeight;
    var nW = img.naturalWidth || 1;
    var nH = img.naturalHeight || 1;
    var ratio = Math.min(vpW / nW, vpH / nH, 1);
    detailZoomState.baseWidth = nW * ratio;
    // 最大缩放 = 原图像素尺寸的 200%（显示宽度达到 2× 原图）
    // scale=1 时显示比例为 ratio（适应窗口），所以达到 200% 需要的 scale = 2 / ratio
    detailZoomState.maxScale = 2 / ratio;
    detailZoomState.scale = 1;
    detailZoomState.tx = 0;
    detailZoomState.ty = 0;
    applyDetailZoom();
  };

  if (img.complete && img.naturalWidth) {
    init();
  } else {
    img.onload = init;
  }

  if (!detailZoomState.bound) {
    bindDetailZoomEvents();
    detailZoomState.bound = true;
  }
}

function applyDetailZoom() {
  var img = document.getElementById('detail-image');
  var ratioEl = document.getElementById('detail-zoom-ratio');
  if (!img) return;
  var displayWidth = detailZoomState.baseWidth * detailZoomState.scale;
  img.style.width = displayWidth + 'px';
  img.style.height = 'auto';
  img.style.transform = 'translate(' + detailZoomState.tx + 'px,' + detailZoomState.ty + 'px)';
  if (ratioEl) {
    // 实际显示宽度 / 原图宽度 = 相对原图的比例
    var pct = Math.round((displayWidth / detailZoomState.naturalWidth) * 100);
    ratioEl.textContent = pct + '%';
  }
}

function detailZoomIn() {
  detailZoomState.scale = Math.min(detailZoomState.scale * 1.25, detailZoomState.maxScale);
  applyDetailZoom();
}

function detailZoomOut() {
  detailZoomState.scale = Math.max(detailZoomState.scale / 1.25, detailZoomState.minScale);
  applyDetailZoom();
}

function detailZoomReset() {
  detailZoomState.scale = 1;
  detailZoomState.tx = 0;
  detailZoomState.ty = 0;
  applyDetailZoom();
}

function bindDetailZoomEvents() {
  var viewport = document.getElementById('detail-image-viewport');
  if (!viewport) return;

  // 拖拽平移
  viewport.addEventListener('mousedown', function(e) {
    if (e.button !== 0) return;
    /* 仅图片支持拖拽缩放；避免拦截视频/PDF 内部交互 */
    var dm = state.materials.find(function(x) { return x.id === state.detailMaterialId; });
    if (!dm || getMaterialKind(dm) !== 'image') return;
    detailZoomState.dragging = true;
    detailZoomState.startX = e.clientX - detailZoomState.tx;
    detailZoomState.startY = e.clientY - detailZoomState.ty;
    viewport.classList.add('dragging');
    e.preventDefault();
  });
  document.addEventListener('mousemove', function(e) {
    if (!detailZoomState.dragging) return;
    detailZoomState.tx = e.clientX - detailZoomState.startX;
    detailZoomState.ty = e.clientY - detailZoomState.startY;
    var img = document.getElementById('detail-image');
    if (img) img.style.transform = 'translate(' + detailZoomState.tx + 'px,' + detailZoomState.ty + 'px)';
  });
  document.addEventListener('mouseup', function() {
    if (detailZoomState.dragging) {
      detailZoomState.dragging = false;
      viewport.classList.remove('dragging');
    }
  });

  // 滚轮缩放（以指针为中心）
  viewport.addEventListener('wheel', function(e) {
    if (!document.getElementById('detail-modal').classList.contains('show')) return;
    /* 仅图片拦截滚轮做缩放；PDF/视频由自身处理内部滚动 */
    var dm = state.materials.find(function(x) { return x.id === state.detailMaterialId; });
    if (!dm || getMaterialKind(dm) !== 'image') return;
    e.preventDefault();
    if (e.deltaY < 0) {
      detailZoomState.scale = Math.min(detailZoomState.scale * 1.1, detailZoomState.maxScale);
    } else {
      detailZoomState.scale = Math.max(detailZoomState.scale / 1.1, detailZoomState.minScale);
    }
    applyDetailZoom();
  }, { passive: false });
}

function toggleDetailAnnotationVisibility(visible) {
  var svg = document.getElementById('detail-annotation-svg');
  svg.style.display = visible ? 'block' : 'none';
}

function toggleDetailLove() {
  if (!state.detailMaterialId) return;
  var m = state.materials.find(function(x) { return x.id === state.detailMaterialId; });
  if (!m) return;

  var btn = document.getElementById('detail-love-btn');
  if (m.favorite) {
    m.favorite = false;
    saveData();
    updateLoveButton(btn, false);
    renderSidebar();
    renderContent();
    showToast('已取消最爱');
  } else {
    var currentFavorites = state.materials.filter(function(x) { return x.favorite; });
    if (currentFavorites.length >= 10) {
      showReplaceFavoriteModal(state.detailMaterialId, function() {
        updateLoveButton(btn, true);
        renderSidebar();
        renderContent();
      });
    } else {
      m.favorite = true;
      saveData();
      updateLoveButton(btn, true);
      renderSidebar();
      renderContent();
      showToast('已加入最爱');
    }
  }
}

function downloadCurrentMaterial() {
  if (state.detailMaterialId) downloadMaterial(state.detailMaterialId);
}

function normalizeExternalLink(value) {
  value = String(value || '').trim();
  if (!value) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = 'https://' + value;
  try {
    var parsed = new URL(value);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) return '';
    return parsed.href;
  } catch (e) {
    return '';
  }
}

function openMaterialLink(id) {
  var m = state.materials.find(function(x) { return x.id === id; });
  var link = m && normalizeExternalLink(m.linkUrl);
  if (!link) {
    showToast('这个素材还没有设置有效链接', 'info');
    return;
  }
  window.open(link, '_blank', 'noopener,noreferrer');
}

function openCurrentMaterialLink() {
  if (state.detailMaterialId) openMaterialLink(state.detailMaterialId);
}

function editCurrentMaterial() {
  var id = state.detailMaterialId;
  if (!id) return;
  closeDetailModal();
  setTimeout(function() { openEditModal(id); }, 200);
}

/* ========== Keyboard Shortcuts ========== */
document.addEventListener('keydown', function(e) {
  if (e.key === 'Escape') {
    if (groupPasteSession.active) cancelGroupPasteMode();
    if (document.getElementById('edit-modal').classList.contains('show')) closeModal();
    if (document.getElementById('batch-edit-modal').classList.contains('show')) closeBatchEditModal();
    if (document.getElementById('detail-modal').classList.contains('show')) closeDetailModal();
  }

  if (document.getElementById('detail-modal').classList.contains('show') && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    var detailMaterial = state.materials.find(function(x) { return x.id === state.detailMaterialId; });
    if (detailMaterial && detailMaterial.images && detailMaterial.images.length > 1) {
      var nextIndex = state.detailImageIndex + (e.key === 'ArrowLeft' ? -1 : 1);
      if (nextIndex >= 0 && nextIndex < detailMaterial.images.length) {
        e.preventDefault();
        openDetail(detailMaterial.id, nextIndex);
      }
    }
  }

  if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
    e.preventDefault();
    document.getElementById('search-input').focus();
  }

  if ((e.metaKey || e.ctrlKey) && e.key === 'z' && !e.shiftKey && annotationState.currentTool) {
    e.preventDefault();
    undoAnnotation();
  }
  if (((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === 'z') || ((e.metaKey || e.ctrlKey) && e.key === 'y')) {
    if (annotationState.currentTool) {
      e.preventDefault();
      redoAnnotation();
    }
  }
});

document.getElementById('edit-modal').addEventListener('click', function(e) {
  if (e.target.id === 'edit-modal') closeModal();
});
document.getElementById('batch-edit-modal').addEventListener('click', function(e) {
  if (e.target.id === 'batch-edit-modal') closeBatchEditModal();
});
document.getElementById('detail-modal').addEventListener('click', function(e) {
  if (e.target.id === 'detail-modal') closeDetailModal();
});

window.addEventListener('resize', function() {
  if (document.getElementById('edit-modal').classList.contains('show') && annotationState.currentTool) {
    positionAnnotationSvg();
  }
  if (document.getElementById('detail-modal').classList.contains('show')) {
    var m = state.materials.find(function(x) { return x.id === state.detailMaterialId; });
    if (m && m.annotations && m.annotations.length > 0) {
      var detailSvg = document.getElementById('detail-annotation-svg');
      var img = document.getElementById('detail-image');
      var imgRect = img.getBoundingClientRect();
      var container = img.parentElement;
      var containerRect = container.getBoundingClientRect();
      detailSvg.style.left = (imgRect.left - containerRect.left) + 'px';
      detailSvg.style.top = (imgRect.top - containerRect.top) + 'px';
      detailSvg.setAttribute('width', imgRect.width);
      detailSvg.setAttribute('height', imgRect.height);
    }
  }

  /* 窗口缩放时重新计算 hero 最爱展示区布局（防抖 200ms） */
  clearTimeout(heroResizeTimer);
  heroResizeTimer = setTimeout(function() {
    var heroEl = document.getElementById('hero');
    if (heroEl && heroEl.getBoundingClientRect().bottom > 0) {
      renderHeroFavorites();
    }
  }, 200);
});

/* ========== 全页切换（滚轮一下切一页） ========== */
var pageSnapLock = false;

function isModalOpen() {
  return document.querySelector('#edit-modal.show, #detail-modal.show, #batch-edit-modal.show, .replace-fav-modal.show') !== null;
}

function snapToPage(targetY) {
  if (pageSnapLock) return;
  pageSnapLock = true;
  window.scrollTo({ top: targetY, behavior: 'smooth' });
  setTimeout(function() { pageSnapLock = false; }, 900);
}

/* 浮动"返回最爱"按钮显隐：第一页隐藏，第二页渐显 */
function updateBackToFavButton() {
  var btn = document.getElementById('back-to-fav-floating');
  if (!btn) return;
  var heroEl = document.getElementById('hero');
  if (!heroEl) return;
  var scrollY = window.pageYOffset || document.documentElement.scrollTop;
  var heroH = heroEl.offsetHeight;
  if (scrollY >= heroH - 5) {
    btn.classList.add('visible');
  } else {
    btn.classList.remove('visible');
  }
}
window.addEventListener('scroll', updateBackToFavButton, { passive: true });

window.addEventListener('wheel', function(e) {
  if (isModalOpen()) return;

  var heroEl = document.getElementById('hero');
  if (!heroEl) return;
  var heroH = heroEl.offsetHeight;
  var scrollY = window.pageYOffset || document.documentElement.scrollTop;

  /* 在第一页（hero），向下滚 → 跳到第二页（app） */
  if (scrollY < heroH - 5 && e.deltaY > 10) {
    e.preventDefault();
    snapToPage(heroH);
    return;
  }

  /* 在第二页，向上滚：所在滚动区已在最顶端才返回最爱页 */
  if (scrollY >= heroH - 5 && e.deltaY < -10) {
    var sidebarEl = e.target && e.target.closest ? e.target.closest('.sidebar') : null;
    var ca = document.getElementById('content-area');
    if (sidebarEl) {
      /* 鼠标在左侧导航栏：以侧边栏自身滚动位置判断（未滚到顶则正常滚侧边栏） */
      if (sidebarEl.scrollTop <= 0) {
        e.preventDefault();
        snapToPage(0);
        return;
      }
    } else {
      /* 右侧素材区 / 顶部栏等：素材区在最顶端 → 返回最爱；否则正常向上翻动素材 */
      if (ca && ca.scrollTop <= 0) {
        e.preventDefault();
        snapToPage(0);
        return;
      }
    }
    /* 未在最顶端 → 不拦截，保持原滚轮逻辑翻动素材 */
  }
}, { passive: false });

/* 键盘支持：PageDown / Space / ArrowDown 切页 */
window.addEventListener('keydown', function(e) {
  if (isModalOpen()) return;
  var heroEl = document.getElementById('hero');
  if (!heroEl) return;
  var heroH = heroEl.offsetHeight;
  var scrollY = window.pageYOffset || document.documentElement.scrollTop;

  if (scrollY < heroH - 5 && (e.key === 'PageDown' || e.key === ' ' || e.key === 'ArrowDown')) {
    e.preventDefault();
    snapToPage(heroH);
  } else if (scrollY >= heroH - 5 && (e.key === 'PageUp' || e.key === 'ArrowUp')) {
    var contentArea = document.getElementById('content-area');
    if (!contentArea || contentArea.scrollTop <= 0) {
      e.preventDefault();
      snapToPage(0);
    }
  }
});

/* 返回最爱 */
function backToFavorites() {
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* 返回顶部 */
function scrollToTop() {
  var contentArea = document.getElementById('content-area');
  if (contentArea) {
    contentArea.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

/* 根据 content-area 滚动位置显示/隐藏返回顶部按钮 */
function updateBackToTop() {
  var contentArea = document.getElementById('content-area');
  var btn = document.getElementById('back-to-top');
  if (!contentArea || !btn) return;
  if (contentArea.scrollTop > 200) {
    btn.classList.add('show');
  } else {
    btn.classList.remove('show');
  }
}

document.getElementById('content-area').addEventListener('scroll', updateBackToTop, { passive: true });

/* COS settings modal: click backdrop to close */
document.getElementById('cos-settings-modal').addEventListener('click', function(e) {
  if (e.target === this) closeCosSettings();
});

/* ========== Init ========== */
(async function init() {
  FolderColorPopover.init();
  loadData();
  updateCosStatusIndicator();
  /* 先与云端同步（若已配置且云端更新），再统一校验「文件是否还存在」 */
  if (isCosConfigured()) {
    await syncFromCloud();
  }
  await verifyMaterialExists();   // 设置每个素材的 m._exists
  rerenderAll();

  setTimeout(function() {
    if (displayableMaterials().length > 0) {
      var hint = document.createElement('div');
      hint.className = 'paste-hint show';
      hint.innerHTML =
        '<svg width="16" height="16" viewBox="0 0 16 16" fill="none">' +
          '<rect x="3" y="2" width="10" height="12" rx="2" stroke="#fff" stroke-width="1.5"/>' +
          '<path d="M6 1H10V3H6V1Z" fill="#fff"/>' +
        '</svg>' +
        '随时按 Ctrl+V 粘贴图片收集素材';
      document.body.appendChild(hint);
      setTimeout(function() {
        hint.style.opacity = '0';
        hint.style.transition = '0.3s';
        setTimeout(function() { hint.remove(); }, 300);
      }, 3000);
    }
  }, 1000);
})();
