// ============================================================
// 通用 MacCMS（苹果CMS）影视源 — XPTV
// 多接口兜底 + 自动探活分类，条目记住来源接口，详情回源不乱
// 用法：改 CONFIG.API_LIST 就行，其余不用动
// 兼容：XML / JSON、CDATA / 纯文本字段、多线路、多分集、搜索
// ============================================================

const CONFIG = {
    // 采集接口，保留到 provide/vod 为止（脚本自己拼 ac/pg/t/wd）
    // 支持 JSON 与 XML，自动识别；第一个能用就作主源，其余备用
    API_LIST: [
        'https://api.wujinapi.com/api.php/provide/vod/',   // 无尽资源
        'https://mujiziyuan00.com/api.php/provide/vod/',   // 母鸡资源
        'https://api.apibdzy.com/api.php/provide/vod/'     // 百度云资源
    ],
    SOURCE_NAME: '综合影视',
    UA: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
    PIC_BATCH: 20,        // 详情补封面每批数量
    TIMEOUT: 20000,
    MAX_TABS: 12,         // 最多保留几个分类页签
    PROBE_TIMEOUT: 8000,
    // 页签优先挑这些分类（按顺序匹配，命中即取，名字对不上就自动忽略）
    // 注：无尽资源的"短剧"分类上游只放得出第一页，所以默认不放进来，需要的话自己加 '短剧'
    PREFER_KEYWORDS: ['国产剧', '美国剧', '韩国剧', '日本剧', '大陆综艺', '国产动漫', '日韩动漫', '动作片', '喜剧片', '剧情片', '科幻片', '纪录片']
};

// 运行期缓存，避免重复探测
let CACHE = null;

function apiBase(idx) {
    return String(CONFIG.API_LIST[idx] || CONFIG.API_LIST[0]).replace(/\/+$/, '');
}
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
        } catch (e) {
            console.error('JSON 解析失败:', e.message || e);
            return [];
        }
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

// ---------------- 接口与分类初始化 ----------------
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

// 分类表里常有空的父分类（"电影""连续剧"只是壳，真实内容挂在子分类上），
// 所以按关键词挑具体分类，挑不够再用剩余分类补齐
function pickTabs(cats) {
    const picked = [];
    const used = {};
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
            const data = await apiGet(i, { ac: 'list' }, CONFIG.PROBE_TIMEOUT);
            const cats = parseClassList(data);
            if (!cats.length) continue;
            CACHE = { api: i, cats: pickTabs(cats) };
            return CACHE;
        } catch (e) {
            console.error('接口' + i + ' 初始化失败:', e.message || e);
        }
    }
    CACHE = { api: 0, cats: [] };
    return CACHE;
}

// ---------------- XPTV 接口 ----------------
async function getLocalInfo() {
    const s = await initSource();
    return jsonify({
        api: 'csp_maccms_multi', name: CONFIG.SOURCE_NAME, type: 3,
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
            } catch (e) {
                console.error('补封面失败:', e.message || e);
            }
        }
    }
}

// 按优先接口顺序取列表，谁先出数据用谁
// 只在第 1 页跨接口兜底：翻到第 2 页还没数据说明到头了，换源只会拿到别的站的内容
async function fetchList(params) {
    const s = await initSource();
    const order = [s.api].concat(CONFIG.API_LIST.map((_, i) => i).filter(i => i !== s.api));
    const list = [];
    for (const idx of order) {
        try {
            const got = mapList(toItems(await apiGet(idx, params)), idx);
            if (got.length) return got;
        } catch (e) {
            console.error('接口' + idx + ' 列表失败:', e.message || e);
        }
        if (parseInt(params.pg || 1, 10) > 1) break;
    }
    return list;
}

async function getCards(ext) {
    ext = argsify(ext);
    const id = ext.id || 'all';
    const page = parseInt(ext.page || 1, 10);
    let list = [];
    try {
        const params = { ac: 'list', pg: page };
        if (id !== 'all') params.t = id;   // 交给服务端过滤，本地不再二次过滤（父分类下挂的是子分类 id，本地筛会全被删掉）
        list = await fetchList(params);
        await fillPics(list);
    } catch (e) {
        console.error('getCards error:', e.message || e);
    }
    return jsonify({ list: list, page: page });
}

function parseTracksFromXml(block) {
    const lines = []; const re = /<dd\b([^>]*)>([\s\S]*?)<\/dd>/g; let m; let idx = 0;
    while ((m = re.exec(block)) !== null) {
        idx++;
        const fm = m[1].match(/flag="([^"]*)"/);
        const flag = fm ? fm[1].trim() : '';
        const raw = m[2].replace(/^\s*<!\[CDATA\[/, '').replace(/\]\]>\s*$/, '');
        const tracks = raw.split('#').map(e => e.trim()).filter(Boolean).map(ep => {
            const pos = ep.indexOf('$');
            if (pos < 0) return null;
            const name = ep.slice(0, pos).trim() || '正片';
            const url = ep.slice(pos + 1).trim();
            return url ? { name: name, ext: { url: url } } : null;
        }).filter(Boolean);
        if (tracks.length) lines.push({ title: flag || ('线路' + idx), tracks: tracks });
    }
    return lines;
}

function parseTracksFromJson(item) {
    const lines = [];
    const froms = String(item.vod_play_from || '').split('$$$');
    String(item.vod_play_url || '').split('$$$').forEach((blk, i) => {
        const tracks = String(blk).split('#').map(e => e.trim()).filter(Boolean).map(ep => {
            const pos = ep.indexOf('$');
            if (pos < 0) return null;
            const name = ep.slice(0, pos).trim() || '正片';
            const url = ep.slice(pos + 1).trim();
            return url ? { name: name, ext: { url: url } } : null;
        }).filter(Boolean);
        if (tracks.length) lines.push({ title: (froms[i] || '').trim() || ('线路' + (i + 1)), tracks: tracks });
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
            const lines = item.__xml !== undefined ? parseTracksFromXml(item.__xml) : parseTracksFromJson(item);
            if (!lines.length) continue;
            return jsonify({ list: lines, info: { vod_pic: itemPic(item) } });
        } catch (e) {
            console.error('getTracks 接口' + idx + ' 失败:', e.message || e);
        }
    }
    return jsonify({ list: [], info: {} });
}

async function getPlayinfo(ext) {
    ext = argsify(ext);
    const url = ext.url || '';
    if (!/^https?:\/\//i.test(url)) return jsonify({ urls: [], headers: [] });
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
    } catch (e) {
        console.error('search error:', e.message || e);
    }
    return jsonify({ list: list, page: page });
}