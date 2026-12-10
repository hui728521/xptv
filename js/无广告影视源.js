// ============================================================
// 无赌博广告 影视源 — XPTV（MacCMS / 苹果CMS 协议）
// 选源原则：只接实测「画面里没有烧赌博广告」的三家接口
//   1) 非凡 api.ffzyapi.com          （ffzy / feifei 系 CDN，实测干净）
//   2) 母鸡 mujiziyuan00.com         （mujizybf 系 CDN，实测干净）
//   3) 魔都 www.mdzyapi.com/at/xml/  （modujx 系 CDN，实测干净）
// 同时做线路级过滤：命中黑名单 CDN 的线路直接丢弃，/share/ 解析页也丢弃
// 想换源只改 CONFIG；想放宽/收紧广告过滤只改 AD_DOMAINS
// ============================================================

const CONFIG = {
    // 采集接口（按顺序作为主源/备用源），同一套 MacCMS 协议
    API_LIST: [
        { name: '非凡', api: 'https://api.ffzyapi.com/api.php/provide/vod/' },
        { name: '母鸡', api: 'https://mujiziyuan00.com/api.php/provide/vod/' },
        { name: '魔都', api: 'https://www.mdzyapi.com/api.php/provide/vod/at/xml/' }
    ],
    SOURCE_NAME: '无广告影视',

    // ---- 广告过滤：域名里含这些关键字 → 整条线路丢弃 ----
    // bdzybf/bdzy = 百度云（片头 0-20 秒赌博横幅，实测两家标题都有）
    // tyyszyw    = 太阳（前 30 秒画面内嵌赌博字幕条）
    // ppqrrs/wujin = 无尽（前段赌博字幕条）
    AD_DOMAINS: ['bdzybf', 'bdzy', 'tyyszyw', 'ppqrrs', 'wujin', '208356', '1802'],

    // ---- 干净线路排序（数字小的排前面，命中即用下标）----
    CLEAN_RANK: ['ffzy', 'feifei', 'mujizybf', 'modujx'],

    UA: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
    TIMEOUT: 20000,
    PROBE_TIMEOUT: 8000,
    PIC_BATCH: 20,
    MAX_TABS: 12,
    // 页签挑这些分类（非凡的「电影片/连续剧」这类父分类是空壳，要落到子分类）
    PREFER_KEYWORDS: ['剧情片', '动作片', '科幻片', '国产剧', '大陆综艺', '国产动漫', '日韩动漫', '纪录片', '短剧']
};

let CACHE = null;

// ---------------- 基础工具 ----------------
function apiBase(idx) { return String(CONFIG.API_LIST[idx].api).replace(/\/+$/, ''); }
function siteRoot(idx) {
    const m = apiBase(idx).match(/^(https?:\/\/[^/]+)/);
    return m ? m[1] : '';
}
function buildUrl(idx, params) {
    const qs = Object.keys(params)
        .filter(k => params[k] !== undefined && params[k] !== null && String(params[k]) !== '')
        .map(k => `${k}=${encodeURIComponent(params[k])}`).join('&');
    return apiBase(idx) + '?' + qs;
}
async function apiGet(idx, params, timeout) {
    const { data } = await $fetch.get(buildUrl(idx, params), {
        headers: { 'User-Agent': CONFIG.UA, 'Referer': siteRoot(idx) + '/' },
        timeout: timeout || CONFIG.TIMEOUT
    });
    return data;
}

function domainOf(u) {
    const m = String(u || '').match(/^https?:\/\/([^\/:?#]+)/i);
    return m ? m[1].toLowerCase() : '';
}
function isAdLine(u) {
    const d = domainOf(u);
    return CONFIG.AD_DOMAINS.some(k => d.indexOf(k.toLowerCase()) > -1);
}
function cleanRank(u) {
    const d = domainOf(u);
    const i = CONFIG.CLEAN_RANK.findIndex(k => d.indexOf(k.toLowerCase()) > -1);
    return i < 0 ? 99 : i;
}
function isDirectM3u8(u) { return /\.m3u8(\?|$)/i.test(String(u || '')); }
function isSharePage(u) { return /\/share\//i.test(String(u || '')); }
// CDN 域名 → 便于识别的短标签
function cdnLabel(u) {
    const d = domainOf(u);
    if (d.indexOf('ffzy') > -1) return '非凡';
    if (d.indexOf('feifei') > -1) return '菲菲';
    if (d.indexOf('mujizybf') > -1) return '母鸡';
    if (d.indexOf('modujx') > -1) return '魔都';
    return d.replace(/\.(com|net|cn|vip|top)$/, '') || '未知';
}

// ---------------- XML / JSON 双兼容 ----------------
function isJson(text) {
    const t = String(text || '').trim();
    return t.startsWith('{') || t.startsWith('[');
}
function xmlText(block, tag) {
    const s = String(block);
    let m = s.match(new RegExp(`<${tag}>\\s*<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>\\s*</${tag}>`));
    if (m) return m[1].trim();
    m = s.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
    if (!m) return '';
    return m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').trim();
}
function toItems(data) {
    if (!data) return [];
    if (isJson(data)) {
        try {
            const j = typeof data === 'string' ? JSON.parse(data) : data;
            const arr = (j && (j.list || j.data)) || [];
            return Array.isArray(arr) ? arr : [];
        } catch (e) { console.error('JSON 解析失败:', e.message || e); return []; }
    }
    const items = []; const re = /<video>([\s\S]*?)<\/video>/g; let m;
    while ((m = re.exec(data)) !== null) items.push({ __xml: m[1] });
    return items;
}
function pick(item, tag, jsonKey) {
    if (item.__xml !== undefined) return xmlText(item.__xml, tag);
    const v = item[jsonKey || tag];
    return v === undefined || v === null ? '' : String(v).trim();
}
function itemId(it) { return pick(it, 'id', 'vod_id'); }
function itemName(it) { return pick(it, 'name', 'vod_name'); }
function itemTid(it) { return pick(it, 'tid', 'type_id'); }
function itemNote(it) { return pick(it, 'note', 'vod_remarks'); }
function itemPic(it) {
    let p = pick(it, 'pic', 'vod_pic');
    if (p && !/^https?:/i.test(p)) p = p.startsWith('//') ? 'https:' + p : '';
    return p;
}

// ---------------- 初始化 ----------------
function parseClassList(data) {
    const cats = [];
    if (isJson(data)) {
        let j; try { j = typeof data === 'string' ? JSON.parse(data) : data; } catch (e) { return cats; }
        (j.class || []).forEach(c => cats.push({ id: String(c.type_id), name: String(c.type_name).trim() }));
    } else {
        const re = /<ty\b([^>]*)>([\s\S]*?)<\/ty>/g; let m;
        while ((m = re.exec(data)) !== null) {
            const idM = m[1].match(/id="(\d+)"/);
            if (idM) cats.push({ id: idM[1], name: m[2].trim() });
        }
    }
    return cats;
}
function pickTabs(cats) {
    const picked = []; const used = {};
    CONFIG.PREFER_KEYWORDS.forEach(kw => {
        const hit = cats.find(c => !used[c.id] && c.name.indexOf(kw) > -1);
        if (hit) { used[hit.id] = 1; picked.push(hit); }
    });
    if (picked.length < 4) {
        cats.forEach(c => {
            if (!used[c.id] && picked.length < CONFIG.MAX_TABS) { used[c.id] = 1; picked.push(c); }
        });
    }
    return picked.slice(0, CONFIG.MAX_TABS);
}
async function initSource() {
    if (CACHE) return CACHE;
    for (let i = 0; i < CONFIG.API_LIST.length; i++) {
        try {
            const cats = parseClassList(await apiGet(i, { ac: 'list' }, CONFIG.PROBE_TIMEOUT));
            if (!cats.length) continue;
            CACHE = { api: i, cats: pickTabs(cats) };
            return CACHE;
        } catch (e) { console.error('接口' + i + ' 初始化失败:', e.message || e); }
    }
    CACHE = { api: 0, cats: [] };
    return CACHE;
}

// ---------------- XPTV 接口 ----------------
async function getLocalInfo() {
    const s = await initSource();
    return jsonify({
        api: 'csp_noads_maccms', name: CONFIG.SOURCE_NAME, type: 3,
        categories: [{ id: 'all', name: '全部' }].concat(s.cats)
    });
}

async function getConfig() {
    const s = await initSource();
    return jsonify({
        ver: 1, title: CONFIG.SOURCE_NAME, site: siteRoot(s.api),
        tabs: [{ name: '全部', ext: { id: 'all' } }].concat(s.cats.map(c => ({ name: c.name, ext: { id: c.id } })))
    });
}

function mapList(items, apiIdx) {
    return items.map(it => ({
        vod_id: itemId(it),
        vod_name: itemName(it),
        vod_pic: itemPic(it),
        vod_remarks: itemNote(it),
        ext: { id: itemId(it), tid: itemTid(it), api: apiIdx }
    })).filter(it => it.vod_id && it.vod_name);
}

async function fillPics(list) {
    const byApi = {};
    list.filter(i => !i.vod_pic).forEach(i => {
        const k = i.ext.api || 0;
        (byApi[k] = byApi[k] || []).push(i.vod_id);
    });
    for (const k of Object.keys(byApi)) {
        const ids = byApi[k];
        for (let i = 0; i < ids.length; i += CONFIG.PIC_BATCH) {
            try {
                const items = toItems(await apiGet(Number(k), { ac: 'detail', ids: ids.slice(i, i + CONFIG.PIC_BATCH).join(',') }));
                const map = {};
                items.forEach(it => { const id = itemId(it), pic = itemPic(it); if (id && pic) map[id] = pic; });
                list.forEach(it => { if (!it.vod_pic && map[it.vod_id]) it.vod_pic = map[it.vod_id]; });
            } catch (e) { console.error('补封面失败:', e.message || e); }
        }
    }
}

// 只在第 1 页跨源兜底，第 2 页空即到底（避免串源）
async function fetchList(params) {
    const s = await initSource();
    const order = [s.api].concat(CONFIG.API_LIST.map((_, i) => i).filter(i => i !== s.api));
    for (const idx of order) {
        try {
            const got = mapList(toItems(await apiGet(idx, params)), idx);
            if (got.length) return got;
        } catch (e) { console.error('接口' + idx + ' 列表失败:', e.message || e); }
        if (parseInt(params.pg || 1, 10) > 1) break;
    }
    return [];
}

async function getCards(ext) {
    ext = argsify(ext);
    const id = ext.id || 'all';
    const page = parseInt(ext.page || 1, 10);
    let list = [];
    try {
        const params = { ac: 'list', pg: page };
        if (id !== 'all') params.t = id;
        list = await fetchList(params);
        await fillPics(list);
    } catch (e) { console.error('getCards error:', e.message || e); }
    return jsonify({ list: list, page: page });
}

// 解析线路 → 过滤广告线路 → 排序干净线路优先
function sanitizeLines(lines) {
    const out = [];
    lines.forEach(line => {
        // 去掉 /share/ 解析页（没有直链，壳子里播不了）和命中广告 CDN 的分集
        line.tracks = line.tracks.filter(t => {
            const u = (t.ext && t.ext.url) || '';
            if (!/^https?:\/\//i.test(u)) return false;
            if (isSharePage(u)) return false;
            if (isAdLine(u)) return false;
            return true;
        });
        if (!line.tracks.length) return;
        out.push(line);
    });
    // 干净度优先，其次集数多的优先，最后按原顺序
    out.sort((a, b) =>
        cleanRank(a.tracks[0].ext.url) - cleanRank(b.tracks[0].ext.url) ||
        b.tracks.length - a.tracks.length
    );
    // 完全重复的线路（同域名 + 同集数 + 同首集地址）去掉；只按域名去重会误删同 CDN 的不同线路
    const seen = {};
    const uniq = out.filter(l => {
        const key = domainOf(l.tracks[0].ext.url) + '|' + l.tracks.length + '|' + l.tracks[0].ext.url;
        if (seen[key]) return false;
        seen[key] = 1;
        return true;
    });
    // 线路名改成「线路N·CDN」，方便一眼看出换线换到了哪家
    return uniq.map((l, i) => ({
        title: '线路' + (i + 1) + '·' + cdnLabel(l.tracks[0].ext.url),
        tracks: l.tracks
    }));
}

function splitTracks(raw, title) {
    const tracks = String(raw).split('#').map(e => e.trim()).filter(Boolean).map(ep => {
        const pos = ep.indexOf('$');
        if (pos < 0) return null;
        const name = ep.slice(0, pos).trim() || '正片';
        const url = ep.slice(pos + 1).trim();
        return url ? { name: name, ext: { url: url } } : null;
    }).filter(Boolean);
    return tracks.length ? { title: title, tracks: tracks } : null;
}

function parseTracksFromXml(block) {
    const lines = []; const re = /<dd\b([^>]*)>([\s\S]*?)<\/dd>/g; let m; let idx = 0;
    while ((m = re.exec(block)) !== null) {
        idx++;
        const fm = m[1].match(/flag="([^"]*)"/);
        const raw = m[2].replace(/^\s*<!\[CDATA\[/, '').replace(/\]\]>\s*$/, '');
        const line = splitTracks(raw, (fm ? fm[1].trim() : '') || ('线路' + idx));
        if (line) lines.push(line);
    }
    return lines;
}

function parseTracksFromJson(item) {
    const lines = [];
    const froms = String(item.vod_play_from || '').split('$$$');
    String(item.vod_play_url || '').split('$$$').forEach((blk, i) => {
        const line = splitTracks(blk, (froms[i] || '').trim() || ('线路' + (i + 1)));
        if (line) lines.push(line);
    });
    return lines;
}

async function getTracks(ext) {
    ext = argsify(ext);
    const vid = ext.id;
    if (!vid) return jsonify({ list: [], info: {} });
    const s = await initSource();
    const first = Number(ext.api === undefined ? s.api : ext.api);
    const order = [first].concat(CONFIG.API_LIST.map((_, i) => i).filter(i => i !== first));
    for (const idx of order) {
        try {
            const items = toItems(await apiGet(idx, { ac: 'detail', ids: vid }));
            if (!items.length) continue;
            const item = items[0];
            const raw = item.__xml !== undefined ? parseTracksFromXml(item.__xml) : parseTracksFromJson(item);
            const clean = sanitizeLines(raw);
            if (!clean.length) continue;
            return jsonify({
                list: clean,
                info: { vod_pic: itemPic(item), vod_desc: pick(item, 'des', 'vod_content') }
            });
        } catch (e) { console.error('getTracks 接口' + idx + ' 失败:', e.message || e); }
    }
    return jsonify({ list: [], info: {} });
}

async function getPlayinfo(ext) {
    ext = argsify(ext);
    const url = ext.url || '';
    if (!/^https?:\/\//i.test(url)) return jsonify({ urls: [], headers: [] });
    // 兜底再拦一次：万一拿到广告线路，宁可报错也不放
    if (isAdLine(url)) {
        console.error('getPlayinfo: 命中广告线路，已拦截', url);
        return jsonify({ urls: [], headers: [] });
    }
    return jsonify({
        urls: [url],
        headers: [{ 'User-Agent': CONFIG.UA, 'Referer': siteRoot(0) + '/' }]
    });
}

async function search(ext) {
    ext = argsify(ext);
    const wd = (ext.wd || ext.text || '').trim();
    const page = parseInt(ext.page || 1, 10);
    if (!wd) return jsonify({ list: [], page: page });
    let list = [];
    try {
        list = await fetchList({ ac: 'videolist', wd: wd, pg: page });
        if (!list.length) list = await fetchList({ ac: 'list', wd: wd, pg: page });
        await fillPics(list);
    } catch (e) { console.error('search error:', e.message || e); }
    return jsonify({ list: list, page: page });
}
