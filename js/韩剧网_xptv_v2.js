// 韩剧网（新韩剧网）- XPTV 影视源 v2
// 站点: https://www.9hanju.com   （hanju7.com 会 301 跳转到这里，直接写新域名更稳）
// 类型: HTML 抓取 + AES-CBC 解密播放
// 分类: 1=韩剧, 3=韩国电影, 4=韩国综艺
// 实测: 分类/详情/多线路/播放全部可用，无需任何 cookie 或验证码
// 注意: 站点自身的搜索接口服务端已损坏（POST /search/ 会被 302 到一个不存在的 code.php），搜索不可用

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const SITE = 'https://www.9hanju.com';
const AES_KEY = 'my-to-newhan-2025';

// ===================== 播放地址解密 =====================
function aesDecrypt(encryptedText, key) {
    try {
        const CryptoJS = createCryptoJS();
        const keyBytes = CryptoJS.enc.Utf8.parse(key.slice(0, 32).padEnd(32, '\0'));
        const encryptedBytes = CryptoJS.enc.Base64.parse(String(encryptedText).trim());
        const iv = CryptoJS.lib.WordArray.create(encryptedBytes.words.slice(0, 4), 16);
        const ciphertext = CryptoJS.lib.WordArray.create(
            encryptedBytes.words.slice(4),
            encryptedBytes.sigBytes - 16
        );
        const decrypted = CryptoJS.AES.decrypt(
            { ciphertext: ciphertext },
            keyBytes,
            { iv: iv, mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.Pkcs7 }
        );
        return decrypted.toString(CryptoJS.enc.Utf8);
    } catch (e) {
        console.error('AES 解密异常:', e.message || e);
        return '';
    }
}

function buildHeaders(referer) {
    return { 'User-Agent': UA, 'Referer': referer || (SITE + '/') };
}

// 图片地址归一化：优先用 pics.9hanju.com 原图，失败再退回站点给的 data-original
function normalizePic(pic, vid) {
    let p = String(pic || '');
    const m = p.match(/[?&]src=([^&]+)/);
    if (m && m[1]) p = 'https://' + m[1].replace(/^https?:\/\//, '');
    if (p.startsWith('//')) p = 'https:' + p;
    if (!p && vid) p = `https://pics.9hanju.com/pics/${vid}.jpg`;
    return p;
}

// ===================== XPTV 接口 =====================
async function getLocalInfo() {
    return jsonify({ ver: 1, name: '韩剧网', api: 'csp_9hanju_v2', type: 3 });
}

async function getConfig() {
    return jsonify({
        ver: 1,
        title: '韩剧网',
        site: SITE,
        tabs: [
            { name: '韩剧', ext: { tid: '1' } },
            { name: '韩国电影', ext: { tid: '3' } },
            { name: '韩国综艺', ext: { tid: '4' } }
        ]
    });
}

async function getCards(ext) {
    ext = argsify(ext);
    const tid = ext.tid || ext.id || '1';
    const page = parseInt(ext.page || 1, 10);
    const list = [];
    try {
        // 第1页 /list/1---.html，第2页起 /list/1---1.html（页码从0开始，所以用 page-1）
        const pg = page > 1 ? (page - 1) : '';
        const url = `${SITE}/list/${tid}---${pg}.html`;
        const { data } = await $fetch.get(url, { headers: buildHeaders(), timeout: 20000 });
        const $ = createCheerio().load(data);
        const seen = {};
        $('li').each((i, el) => {
            const $el = $(el);
            const $a = $el.find('a.tu').first();
            if (!$a.length) return;
            const href = $a.attr('href') || '';
            const idMatch = href.match(/\/detail\/(\d+)/);
            if (!idMatch) return;
            const vid = idMatch[1];
            if (seen[vid]) return;
            const vodName = ($el.find('p a').first().text().trim() || $a.attr('title') || '').trim();
            if (!vodName) return;
            seen[vid] = 1;
            list.push({
                vod_id: vid,
                vod_name: vodName,
                vod_pic: normalizePic($a.attr('data-original'), vid),
                vod_remarks: $a.find('.tip').text().trim(),
                ext: { id: vid, url: SITE + '/detail/' + vid + '.html' }
            });
        });
    } catch (e) {
        console.error('getCards error:', e.message || e);
    }
    return jsonify({ list: list, page: page });
}

async function getTracks(ext) {
    ext = argsify(ext);
    const vid = ext.id;
    const url = ext.url || (vid ? SITE + '/detail/' + vid + '.html' : '');
    if (!url) return jsonify({ list: [], info: {} });
    try {
        const { data } = await $fetch.get(url, { headers: buildHeaders(), timeout: 20000 });
        const $ = createCheerio().load(data);

        const info = { vod_pic: '', vod_desc: '' };
        info.vod_pic = normalizePic($('meta[property="og:image"]').attr('content'), vid);
        info.vod_desc = $('.juqing').text().trim() || $('meta[name="description"]').attr('content') || '';

        // 详情页里每个播放源是一块 .box，块内 .name dd 是线路名，.play li a[onclick] 是剧集
        const lines = [];
        $('.box').each((i, el) => {
            const $box = $(el);
            const $play = $box.find('div.play');
            if (!$play.length) return;
            const lineName = $box.find('.name dd').first().text().trim() || ('线路' + (lines.length + 1));
            const tracks = [];
            $play.find('li a[onclick]').each((j, a) => {
                const $a = $(a);
                const onclick = $a.attr('onclick') || '';
                const name = $a.text().trim();
                const m = onclick.match(/bb_a\(\s*['"]([^'"]+)['"]/);
                if (!m || !name) return;
                tracks.push({ name: name, ext: { epId: m[1], vid: vid } });
            });
            if (tracks.length) lines.push({ title: lineName, tracks: tracks });
        });

        return jsonify({ list: lines, info: info });
    } catch (e) {
        console.error('getTracks error:', e.message || e);
        return jsonify({ list: [], info: {} });
    }
}

async function getPlayinfo(ext) {
    ext = argsify(ext);
    const epId = ext.epId;
    if (!epId) return jsonify({ urls: [], headers: [] });
    try {
        const apiUrl = `${SITE}/u/u1.php?ud=${encodeURIComponent(epId)}`;
        const { data: encrypted } = await $fetch.get(apiUrl, {
            headers: buildHeaders(SITE + '/detail/'),
            timeout: 20000
        });
        const enc = String(encrypted || '').trim();
        if (enc.length < 20) {
            console.error('getPlayinfo: 加密串为空，epId 可能已失效');
            return jsonify({ urls: [], headers: [] });
        }
        const realUrl = aesDecrypt(enc, AES_KEY).trim();
        if (!/^https?:\/\//i.test(realUrl)) {
            console.error('getPlayinfo: 解密失败或结果不是合法地址');
            return jsonify({ urls: [], headers: [] });
        }
        return jsonify({
            urls: [realUrl],
            headers: [{ 'User-Agent': UA, 'Referer': SITE + '/' }]
        });
    } catch (e) {
        console.error('getPlayinfo error:', e.message || e);
        return jsonify({ urls: [], headers: [] });
    }
}

async function search(ext) {
    ext = argsify(ext);
    const keyword = (ext.text || ext.wd || '').trim();
    const page = parseInt(ext.page || 1, 10);
    const list = [];
    if (!keyword) return jsonify({ list: list, page: page });
    try {
        const postData = `show=searchkey&keyboard=${encodeURIComponent(keyword)}`;
        const { data } = await $fetch.post(`${SITE}/search/`, postData, {
            headers: {
                'User-Agent': UA,
                'Referer': SITE + '/',
                'Content-Type': 'application/x-www-form-urlencoded'
            },
            timeout: 20000
        });
        const $ = createCheerio().load(data);
        $('li').each((i, el) => {
            const $el = $(el);
            const $a = $el.find('p#name a').first();
            if (!$a.length) return;
            const href = $a.attr('href') || '';
            const m = href.match(/\/detail\/(\d+)/);
            if (!m) return;
            const vid = m[1];
            list.push({
                vod_id: vid,
                vod_name: $a.text().trim() || $a.attr('title') || '',
                vod_pic: `https://pics.9hanju.com/pics/${vid}.jpg`,
                vod_remarks: $el.find('p#time').text().trim(),
                ext: { id: vid, url: SITE + '/detail/' + vid + '.html' }
            });
        });
    } catch (e) {
        console.error('search error（站点搜索接口已失效，属正常现象）:', e.message || e);
    }
    return jsonify({ list: list, page: page });
}