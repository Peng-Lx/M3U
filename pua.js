/*
 * LoveH（https://loveh.org）—— XPTV type=3 自定义扩展
 * -----------------------------------
 * 列表：站点为 WordPress 主题，列表/搜索/分类都是服务端渲染 HTML
 *       首页 https://loveh.org/?paged=N
 *       分类 https://loveh.org/?cat=ID&paged=N
 *       搜索 https://loveh.org/?s=关键词
 * 取流：每篇文章内嵌 iframe -> https://txxx.com/embed/{video_id}/?source=xxx
 *       GET https://txxx.com/api/videofile.php?video_id={id}&lifetime=8640000
 *       返回的 video_url 是「西里尔字母替换 + base64」的路径，需还原
 *       拼成 https://txxx.com/get_file/... 后 302 到 ahcdn 的 mp4 直链
 * -----------------------------------
 * 兼容性：只用 JSON.parse / JSON.stringify 与 $fetch，
 *         不依赖 jsonify / argsify / $print / Buffer / TextDecoder
 */

var BASE = 'https://loveh.org'
var TX = 'https://txxx.com'
var UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/* ============================ 基础工具 ============================ */

function merge(a, b) {
    var o = {}
    var k
    for (k in a) if (a.hasOwnProperty(k)) o[k] = a[k]
    for (k in b) if (b.hasOwnProperty(k)) o[k] = b[k]
    return o
}

function num(v, d) {
    var n = Number(v)
    if (isNaN(n)) return d
    return n
}

function bodyOf(res) {
    if (res === null || res === undefined) return ''
    if (typeof res === 'string') return res
    if (res.data !== undefined) {
        return typeof res.data === 'string' ? res.data : JSON.stringify(res.data)
    }
    return String(res)
}

function statusOf(res) {
    if (res && res.status !== undefined) return res.status
    return 0
}

function asJson(txt) {
    if (txt === null || txt === undefined) return null
    if (typeof txt === 'object') return txt
    try {
        return JSON.parse(txt)
    } catch (e) {
        return null
    }
}

function headOf(res) {
    var s = String(bodyOf(res))
    s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ')
    s = s.replace(/<[^>]*>/g, ' ')
    s = s.replace(/\s+/g, ' ')
    return s.substring(0, 60)
}

function pageHeaders() {
    return {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'ja,en;q=0.8',
    }
}

function txHeaders(ref, host) {
    return {
        'User-Agent': UA,
        Accept: '*/*',
        'Accept-Language': 'ja,en;q=0.8',
        Referer: ref || 'https://' + (host || 'txxx.com') + '/',
        Origin: 'https://' + (host || 'txxx.com'),
    }
}

function decodeEntities(s) {
    s = String(s || '')
    s = s.replace(/&amp;/g, '&')
    s = s.replace(/&lt;/g, '<')
    s = s.replace(/&gt;/g, '>')
    s = s.replace(/&quot;/g, '"')
    s = s.replace(/&#0?39;/g, "'")
    s = s.replace(/&nbsp;/g, ' ')
    s = s.replace(/&#(\d+);/g, function (m, d) {
        var n = Number(d)
        if (!n) return m
        if (n < 128) return String.fromCharCode(n)
        // 只处理常见日文范围，避免依赖 String.fromCodePoint
        return m
    })
    return s
}

/* ============================ 配置 ============================ */

function getConfig() {
    return JSON.stringify({
        ver: 1,
        title: 'LoveH',
        site: 'https://loveh.org',
        tabs: [
            { name: '最新', ext: { path: '/?paged=1' } },
            { name: '禁断', ext: { path: '/?cat=6' } },
            { name: '寝取り・略奪愛', ext: { path: '/?cat=46' } },
            { name: '浮気・不倫', ext: { path: '/?cat=83' } },
            { name: '誘ってエッチ', ext: { path: '/?cat=277' } },
            { name: 'フェラ', ext: { path: '/?cat=125' } },
            { name: 'コスプレ', ext: { path: '/?cat=156' } },
            { name: '乱交', ext: { path: '/?cat=219' } },
        ],
    })
}

/* ============================ 列表 ============================ */

function makeCard(id, title, pic, remark) {
    return {
        vod_id: String(id),
        vod_name: title,
        vod_pic: pic || '',
        vod_remarks: remark || '',
        ext: { id: String(id) },
    }
}

// 列表页里每张卡片形如：
// <a href="https://loveh.org/?p=264750" title="标题 TXXX"><div id="entrybox">
//   <div id="entryphoto"><img src="缩略图" ...><div class="playtaime">20:30</div>
function parseList(html) {
    var out = []
    var seen = {}
    var re = /<a href="https:\/\/loveh\.org\/\?p=(\d+)" title="([^"]*)"[\s\S]{0,900}?<img[^>]*src="([^"]+)"/g
    var m
    while ((m = re.exec(html)) !== null) {
        var id = m[1]
        if (seen[id]) continue
        seen[id] = 1
        var title = decodeEntities(m[2])
        title = title.replace(/\s*TXXX\s*$/i, '').replace(/\s*女の子のための無料.*$/i, '').trim()
        var pic = m[3]
        // 时长：取该卡片附近的 playtaime
        var tail = html.substring(m.index, m.index + 1200)
        var dm = tail.match(/class="playtaime">([^<]*)</)
        var remark = dm ? dm[1].trim() : ''
        out.push(makeCard(id, title, pic, remark))
    }
    return out
}

async function getCards(ext) {
    ext = asJson(ext) || {}
    var path = ext.path || '/?paged=1'
    var pg = num(ext.page, 1) || 1
    if (pg > 1) {
        if (path.indexOf('paged=') >= 0) path = path.replace(/paged=\d+/, 'paged=' + pg)
        else path = path + (path.indexOf('?') >= 0 ? '&' : '?') + 'paged=' + pg
    }
    var url = path.indexOf('http') === 0 ? path : BASE + path
    var res = await $fetch.get(url, { headers: pageHeaders() })
    var html = bodyOf(res)
    if (statusOf(res) >= 400 || !html) {
        return JSON.stringify({ list: [], msg: 'HTTP ' + statusOf(res) + ' ｜ ' + headOf(res) })
    }
    var cards = parseList(html)
    return JSON.stringify({ list: cards, page: pg, pagecount: 9999 })
}

/* ============================ 详情 ============================ */

// 文章页里找嵌入播放器
// 常见：<iframe src="https://txxx.com/embed/19149877/?source=xxx">
//       <iframe src="https://spankbang.com/9zjiw/embed/">
// 同构站点：txxx.com / vjav.com / senzuri.tube / vid-mg.com …（KVS，接口一致）
function findEmbed(html) {
    var m = html.match(/<iframe[^>]*src="([^"]+)"/i)
    var src = m ? m[1] : ''
    if (!src) {
        var f = html.match(/(https?:\/\/[a-z0-9.-]+\/[^"'\s]*?\/embed\/[a-z0-9]+)/i)
        src = f ? f[1] : ''
    }
    if (!src) return null
    var h = src.match(/^https?:\/\/([^\/]+)/i)
    if (!h) return null
    var idm = src.match(/\/embed\/([a-z0-9]+)/i)
    return { host: h[1], id: idm ? idm[1] : '', url: src }
}

// 西里尔同形字母 → ASCII（接口返回的 base64 被替换过）
var HOMO = {
    '\u0410': 'A', '\u0412': 'B', '\u0421': 'C', '\u0415': 'E', '\u041d': 'H', '\u041a': 'K',
    '\u041c': 'M', '\u041e': 'O', '\u0420': 'P', '\u0422': 'T', '\u0425': 'X', '\u0423': 'Y',
    '\u0430': 'a', '\u0432': 'b', '\u0441': 'c', '\u0435': 'e', '\u043e': 'o', '\u0440': 'p',
    '\u0445': 'x', '\u0443': 'y', '\u0456': 'i',
}

// 纯 JS base64 解码（不依赖 atob / Buffer）
function b64decode(str) {
    var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
    var s = String(str).replace(/[^A-Za-z0-9+/=]/g, '')
    var out = ''
    var i = 0
    while (i < s.length) {
        var c1 = chars.indexOf(s.charAt(i++))
        var c2 = chars.indexOf(s.charAt(i++))
        var c3 = chars.indexOf(s.charAt(i++))
        var c4 = chars.indexOf(s.charAt(i++))
        if (c1 < 0) continue
        if (c2 < 0) break
        out += String.fromCharCode((c1 << 2) | ((c2 & 0x30) >> 4))
        if (c3 >= 0 && s.charAt(i - 1) !== '=') {
            out += String.fromCharCode(((c2 & 0x0f) << 4) | ((c3 & 0x3c) >> 2))
            if (c4 >= 0 && s.charAt(i - 1) !== '=') {
                out += String.fromCharCode(((c3 & 0x03) << 6) | (c4 & 0x3f))
            }
        }
    }
    return out
}

// 把视频地址还原成可请求的路径
// 两种格式：
//   a) 整串 base64 → "/get_file/.../x_hq.mp4/?d=..&br=..&ti=.."
//   b) "路径base64,参数base64" → 逗号分隔，前半路径、后半是 ?d=..&br=..&ti=..
// 尾部常混入二进制签名，遇到不可打印字符即截断
function restorePath(v) {
    var s = String(v || '')
    var t = ''
    for (var i = 0; i < s.length; i++) {
        var ch = s.charAt(i)
        var code = s.charCodeAt(i)
        if (code > 127) t += HOMO[ch] || ch
        else t += ch
    }
    t = t.replace(/~+$/, '')
    var parts = t.split(',')
    var head = printable(b64decode(parts[0]))
    var tail = parts.length > 1 ? printable(b64decode(parts.slice(1).join(','))) : ''
    var out = head.replace(/[\s]+$/, '')
    if (tail) {
        tail = tail.replace(/^[?&]+/, '').replace(/[\s]+$/, '')
        if (tail) out = out.replace(/[?&]+$/, '') + '?' + tail
    }
    out = out.replace(/\?+$/, '')
    if (out && out.charAt(0) !== '/' && out.indexOf('http') !== 0) out = '/' + out
    return out
}

// 截掉二进制尾巴
function printable(str) {
    var out = String(str || '')
    for (var k = 0; k < out.length; k++) {
        var c = out.charCodeAt(k)
        if (c < 32 || c > 126) return out.slice(0, k)
    }
    return out
}

// YouJizz：embed 页里有 dataEncodings = [{quality, filename}, ...]，filename 是签名 mp4
async function youjizzUrls(embedUrl, host) {
    var res = await $fetch.get(embedUrl, { headers: txHeaders('https://' + host + '/', host) })
    var html = bodyOf(res)
    var st = statusOf(res)
    if (statusOf(res) >= 400 || !html) throw new Error('youjizz HTTP ' + st)
    var items = []
    var re = /"quality":"(\d+)"[\s\S]{0,200}?"filename":"([^"]+)"/g
    var m
    while ((m = re.exec(html)) !== null) {
        var u = m[2].replace(/\\\//g, '/')
        if (u.indexOf('//') === 0) u = 'https:' + u
        else if (u.indexOf('/') === 0) u = 'https://' + host + u
        items.push({ q: Number(m[1]), url: u })
    }
    if (!items.length) throw new Error('youjizz 无播放地址')
    items.sort(function (a, b) {
        return b.q - a.q
    })
    var urls = []
    var labels = []
    for (var i = 0; i < items.length; i++) {
        urls.push(items[i].url)
        labels.push(items[i].q + 'p')
    }
    return { urls: urls, labels: labels }
}

// 跟随 /get_file 的 302，拿到 ahcdn 上的最终直链
// 好处：最终地址对 UA / Referer 都宽容（实测 Lavf、stagefright 这类播放器 UA 也能 206），
// 避免播放器不带自定义 UA 时被源站 429
async function resolveFinal(u, host) {
    try {
        var h = txHeaders('https://' + host + '/', host)
        h.Range = 'bytes=0-1'
        var o = await $fetch.get(u, { headers: h })
        var fin = ''
        if (o) fin = o.url || o.responseURL || ''
        if (!fin && o && o.headers) fin = o.headers.location || o.headers.Location || ''
        if (/^https?:\/\/[^\/]*ahcdn\.com\//.test(fin)) return fin
    } catch (e) {}
    return ''
}

// 取一条视频的所有可用地址（通常 hq 一档）
async function videoUrls(host, videoId, ref) {
    var base = 'https://' + host
    var u = base + '/api/videofile.php?video_id=' + videoId + '&lifetime=8640000'
    var res = await $fetch.get(u, { headers: txHeaders(ref, host) })
    var body = bodyOf(res)
    var st = statusOf(res)
    var arr = asJson(body)
    if (arr && arr.error) throw new Error('videofile: ' + (arr.msg || 'not_found'))
    if (!arr || !arr.length) throw new Error('videofile HTTP ' + st + ' ｜ ' + headOf(res))
    var urls = []
    var labels = []
    for (var i = 0; i < arr.length; i++) {
        var p = restorePath(arr[i].video_url)
        if (!p) continue
        if (p.charAt(0) === '/') p = base + p
        urls.push(p)
        labels.push(String(arr[i].format || '').replace(/^_/, '').replace(/\.mp4$/, ''))
    }
    if (!urls.length) throw new Error('videofile 无地址')
    // 最终直链排第一，/get_file/ 原地址留作兜底
    var fin = await resolveFinal(urls[0], host)
    if (fin) urls.unshift(fin)
    return { urls: urls, labels: labels }
}

/* ============================ 分集 ============================ */

async function getTracks(ext) {
    ext = asJson(ext) || {}
    var id = String(ext.id || '')
    var title = ext.name || ''
    var tracks = [
        {
            name: '在线播放',
            ext: { id: id, name: title },
        },
    ]
    return JSON.stringify({ list: [{ title: '线路1 · 源站', tracks: tracks }] })
}

/* ============================ 播放 ============================ */

async function getPlayinfo(ext) {
    ext = asJson(ext) || {}
    var id = String(ext.id || '')
    var pageUrl = BASE + '/?p=' + id
    var step = ''
    try {
        var res = await $fetch.get(pageUrl, { headers: pageHeaders() })
        var html = bodyOf(res)
        if (statusOf(res) >= 400 || !html) throw new Error('HTTP ' + statusOf(res) + ' ｜ ' + headOf(res))
        var em = findEmbed(html)
        step = '页面无嵌入播放器'
        if (!em) {
            if (/ero-video\.net\/movie/i.test(html)) throw new Error('该片为站外片源（ero-video），无法直连')
            if (/Purauifla\s*\(/i.test(html)) throw new Error('该片为 uraui 播放器片源，无法直连')
            throw new Error(step)
        }

        var r
        if (/youjizz\./i.test(em.host)) r = await youjizzUrls(em.url, em.host)
        else if (/spankbang\./i.test(em.host)) throw new Error('该片为 spankbang 片源，站点有防护无法直连')
        else r = await videoUrls(em.host, em.id, em.url)
        var headers = {
            'User-Agent': UA,
            Accept: '*/*',
            Referer: 'https://' + em.host + '/',
            Origin: 'https://' + em.host,
        }
        return JSON.stringify({
            urls: r.urls,
            headers: headers,
            msg: (r.labels[0] || '').toUpperCase() + ' ｜ ' + em.host,
        })
    } catch (err) {
        return JSON.stringify({ urls: [], msg: String(err).substring(0, 110) })
    }
}

/* ============================ 搜索 ============================ */

async function search(ext) {
    ext = asJson(ext) || {}
    var text = ext.text || ext.wd || ext.keyword || ''
    if (!text) return JSON.stringify({ list: [] })
    var url = BASE + '/?s=' + encodeURIComponent(text)
    try {
        var res = await $fetch.get(url, { headers: pageHeaders() })
        var cards = parseList(bodyOf(res))
        return JSON.stringify({ list: cards })
    } catch (e) {
        return JSON.stringify({ list: [] })
    }
}
