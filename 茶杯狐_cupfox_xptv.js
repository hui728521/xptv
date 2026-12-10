// ============================================================
// 茶杯狐 cupfox — XPTV 影视源（HTML 解析版，无验证码）
// 站点：www.chabeihu.net（茶杯狐官网，ecupfox.com 内容相同）
// 结构：分类 /frim/index{tid}-{page}.html 详情 /movie/index{id}.html
//      播放 /play/{id}-{线路}-{集}.html，播放地址直接在页面里（部分线路需靠选集锚点取）
// 实测：分类、翻页、详情多线路、播放直出 m3u8、搜索全部可用
// ============================================================

const SITE = 'https://www.chabeihu.net';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const TIMEOUT = 20000;

const TABS = [
    { name: '电影', tid: '1' },
    { name: '电视剧', tid: '2' },
    { name: '综艺', tid: '3' },
    { name: '动漫', tid: '4' }
];

function headers(referer) {
    return { 'User-Agent': UA, 'Referer': referer || (SITE + '/') };
}

async function getHtml(url, referer) {
    const { data } = await $fetch.get(url, { headers: headers(referer), timeout: TIMEOUT });
    return data || '';
}

function abs(url) {
    if (!url) return '';
    if (/^https?:/i.test(url)) return url;
    if (url.startsWith('//')) return 'https:' + url;
    return SITE + (url.startsWith('/') ? url : '/' + url);
}

// ---------------- XPTV 接口 ----------------
async function getLocalInfo() {
    return jsonify({
        api: 'csp_cupfox_html', name: '茶杯狐', type: 3,
        categories: TABS.map(t => ({ id: t.tid, name: t.name }))
    });
}

async function getConfig() {
    return jsonify({
        ver: 1, title: '茶杯狐', site: SITE,
        tabs: TABS.map(t => ({ name: t.name, ext: { id: t.tid } }))
    });
}

async function getCards(ext) {
    ext = argsify(ext);
    const tid = ext.id || ext.tid || '1';
    const page = parseInt(ext.page || 1, 10);
    const list = [];
    try {
        const url = page > 1 ? `${SITE}/frim/index${tid}-${page}.html` : `${SITE}/frim/index${tid}.html`;
        const html = await getHtml(url, SITE + '/');
        const $ = createCheerio().load(html);
        const seen = {};
        $('.module-item').each((i, el) => {
            const $item = $(el);
            const $a = $item.find('a.module-item-pic').first();
            let href = $a.attr('href') || '';
            const m = href.match(/\/movie\/index(\d+)\.html/);
            if (!m) return;
            const id = m[1];
            if (seen[id]) return;
            const name = ($a.attr('title') || $item.find('.module-item-title').text() || '').trim();
            if (!name) return;
            seen[id] = 1;
            list.push({
                vod_id: id,
                vod_name: name,
                vod_pic: abs($item.find('img').attr('data-src') || $item.find('img').attr('src') || ''),
                vod_remarks: $item.find('.module-item-text').text().trim(),
                ext: { id: id, url: SITE + '/movie/index' + id + '.html' }
            });
        });
    } catch (e) {
        console.error('getCards error:', e.message || e);
    }
    return jsonify({ list: list, page: page });
}

async function getTracks(ext) {
    ext = argsify(ext);
    const videoId = ext.id;
    if (!videoId) return jsonify({ list: [], info: {} });
    try {
        const html = await getHtml(SITE + '/movie/index' + videoId + '.html', SITE + '/');
        const $ = createCheerio().load(html);

        const info = {
            vod_pic: abs($('meta[property="og:image"]').attr('content') || ''),
            vod_desc: ($('meta[property="og:description"]').attr('content') || '').trim()
        };

        // 每个播放源是一个 .module-player-list 块；页内同一线路会重复两次（排序区和滚动区），按 href 去重
        const lines = [];
        $('.module-player-list').each((li, box) => {
            const $box = $(box);
            const eps = [];
            const seen = {};
            $box.find('li a').each((j, a) => {
                const $a = $(a);
                let href = $a.attr('href') || '';
                if (!/\/play\/\d+-\d+-\d+\.html/.test(href)) return;
                if (seen[href]) return;
                seen[href] = 1;
                // 集名优先用 title；有的线路这里直接就是 m3u8 地址
                let name = ($a.attr('title') || $a.text() || '').trim();
                if (/^https?:\/\//i.test(name)) name = '第' + String(eps.length + 1).padStart(2, '0') + '集';
                eps.push({ name: name || ('第' + (eps.length + 1) + '集'), ext: { url: abs(href) } });
            });
            if (!eps.length) return;
            const lineNo = (eps[0].ext.url.match(/-(\d+)-\d+\.html$/) || [])[1];
            lines.push({
                title: lineNo === undefined ? ('线路' + (lines.length + 1)) : ('线路' + (Number(lineNo) + 1)),
                tracks: eps
            });
        });

        // 线路排序：集数多的线路放前面（集数少的常是残缺线/预告线）
        lines.sort((a, b) => b.tracks.length - a.tracks.length);
        return jsonify({ list: lines, info: info });
    } catch (e) {
        console.error('getTracks error:', e.message || e);
        return jsonify({ list: [], info: {} });
    }
}

// 从播放页里挖出真正的播放地址
function resolvePlayUrl(html) {
    const nowM = html.match(/var\s+now\s*=\s*"([^"]*)"/);
    const now = nowM ? nowM[1].trim() : '';

    let url = '';
    // 1) now 本身就是直链
    if (/^https?:\/\/[^\s"']+\.m3u8/i.test(now)) url = now;
    if (!url) {
        // 2) 选集里当前集的锚点（class="playon"），它的 title 就是地址
        const onM = html.match(/class="\s*playon"[^>]*>\s*<a[^>]*title="([^"]+)"/i);
        if (onM && /^https?:\/\//i.test(onM[1])) url = onM[1].trim();
    }
    if (!url) {
        // 3) 整页里第一个 m3u8（排除样式表/脚本）
        const any = html.match(/https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*/i);
        if (any) url = any[0];
    }
    // ffzy 系的 /share/xxxx 是解析分享页，没有第三方解析服务播不了，直接判为不可用，让用户换线
    const final = url || now;
    if (/\/share\//i.test(final) || /\/share\//i.test(now)) return '';
    return final;
}

async function getPlayinfo(ext) {
    ext = argsify(ext);
    const url = ext.url;
    if (!url) return jsonify({ urls: [], headers: [] });
    try {
        const html = await getHtml(abs(url), SITE + '/');
        const real = resolvePlayUrl(html);
        if (!/^https?:\/\//i.test(real)) {
            console.error('getPlayinfo: 没解析出播放地址，原始值 =', real);
            return jsonify({ urls: [], headers: [] });
        }
        return jsonify({
            urls: [real],
            headers: [{ 'User-Agent': UA, 'Referer': SITE + '/' }]
        });
    } catch (e) {
        console.error('getPlayinfo error:', e.message || e);
        return jsonify({ urls: [], headers: [] });
    }
}

async function search(ext) {
    ext = argsify(ext);
    const wd = (ext.wd || ext.text || '').trim();
    const page = parseInt(ext.page || 1, 10);
    const list = [];
    if (!wd) return jsonify({ list: list, page: page });
    try {
        const body = 'searchword=' + encodeURIComponent(wd);
        const { data } = await $fetch.post(SITE + '/search.php', body, {
            headers: {
                'User-Agent': UA,
                'Referer': SITE + '/',
                'Content-Type': 'application/x-www-form-urlencoded'
            },
            timeout: TIMEOUT
        });
        const $ = createCheerio().load(data || '');
        $('.module-search-item').each((i, el) => {
            const $item = $(el);
            const $a = $item.find('a.module-item-pic').first();
            let href = $a.attr('href') || '';
            const m = href.match(/\/movie\/index(\d+)\.html/);
            if (!m) return;
            const id = m[1];
            const name = ($item.find('h3 a').attr('title') || $item.find('h3 a').text() || '').trim();
            if (!name) return;
            list.push({
                vod_id: id,
                vod_name: name,
                vod_pic: abs($item.find('img').attr('data-src') || ''),
                vod_remarks: $item.find('a.video-serial').text().trim(),
                ext: { id: id, url: SITE + '/movie/index' + id + '.html' }
            });
        });
    } catch (e) {
        console.error('search error:', e.message || e);
    }
    return jsonify({ list: list, page: page });
}