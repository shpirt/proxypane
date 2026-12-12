import { isBundleName, MAX_APP_BUNDLES } from '@proxypane/contract';

export interface CatalogAppItem {
  category: string;
  name: string;
  bundleName: string;
}

export interface BundleBatchParseResult {
  valid: string[];
  invalid: string[];
}

export const APP_CATALOG_CATEGORIES: string[] = [
  '全部',
  '社交',
  '支付银行',
  '影音',
  '购物出行',
  '办公网盘',
  '系统工具'
];

export const HARMONY_APP_CATALOG: CatalogAppItem[] = [
  { category: '社交', name: '微信', bundleName: 'com.tencent.wechat' },
  { category: '社交', name: 'QQ', bundleName: 'com.tencent.mqq' },
  { category: '社交', name: '小红书', bundleName: 'com.xingin.xhs_hos' },
  { category: '社交', name: '微博', bundleName: 'com.sina.weibo.stage' },
  { category: '社交', name: '知乎', bundleName: 'com.zhihu.hmos' },
  { category: '社交', name: '豆瓣', bundleName: 'com.douban.frodo.hm' },
  { category: '社交', name: '贴吧', bundleName: 'com.baidu.tieba.hm' },
  { category: '支付银行', name: '支付宝', bundleName: 'com.alipay.mobile.client' },
  { category: '支付银行', name: '云闪付', bundleName: 'com.unionpay.hmos.wallet' },
  { category: '支付银行', name: '招商银行', bundleName: 'cmb.pb.hmos' },
  { category: '支付银行', name: '中国工商银行', bundleName: 'com.icbc.harmonyclient' },
  { category: '支付银行', name: '中国建设银行', bundleName: 'com.ccb.harmony' },
  { category: '支付银行', name: '中国银行', bundleName: 'com.boc.harmony' },
  { category: '支付银行', name: '中国农业银行', bundleName: 'com.abchina.harmony' },
  { category: '影音', name: '哔哩哔哩', bundleName: 'tv.danmaku.bilibilihm' },
  { category: '影音', name: '抖音', bundleName: 'com.ss.hm.ugc.aweme' },
  { category: '影音', name: '快手', bundleName: 'com.kuaishou.hmapp' },
  { category: '影音', name: '爱奇艺', bundleName: 'com.qiyi.video.hmos' },
  { category: '影音', name: '腾讯视频', bundleName: 'com.tencent.videohm' },
  { category: '影音', name: '优酷', bundleName: 'com.youku.hmapp' },
  { category: '影音', name: 'QQ 音乐', bundleName: 'com.tencent.hm.qqmusic' },
  { category: '影音', name: '网易云音乐', bundleName: 'com.netease.cloudmusic.hm' },
  { category: '购物出行', name: '淘宝', bundleName: 'com.taobao.taobao4hmos' },
  { category: '购物出行', name: '京东', bundleName: 'com.jd.hm.mall' },
  { category: '购物出行', name: '拼多多', bundleName: 'com.xunmeng.pinduoduo.hos' },
  { category: '购物出行', name: '美团', bundleName: 'com.sankuai.hmeituan' },
  { category: '购物出行', name: '饿了么', bundleName: 'me.ele.hmos' },
  { category: '购物出行', name: '高德地图', bundleName: 'com.amap.hmapp' },
  { category: '购物出行', name: '滴滴出行', bundleName: 'com.sdu.didi.hmos' },
  { category: '购物出行', name: '铁路 12306', bundleName: 'com.MobileTicket.hmos' },
  { category: '办公网盘', name: '飞书', bundleName: 'com.ss.feishu.hm' },
  { category: '办公网盘', name: '钉钉', bundleName: 'com.alibaba.dingtalk.hmos' },
  { category: '办公网盘', name: '企业微信', bundleName: 'com.tencent.wework.hmos' },
  { category: '办公网盘', name: 'WPS Office', bundleName: 'cn.wps.moffice_eng.hm' },
  { category: '办公网盘', name: '百度网盘', bundleName: 'com.baidu.hm.netdisk' },
  { category: '办公网盘', name: '阿里云盘', bundleName: 'com.alicloud.databox.hm' },
  { category: '系统工具', name: '华为浏览器', bundleName: 'com.huawei.hmos.browser' },
  { category: '系统工具', name: '华为应用市场', bundleName: 'com.huawei.hmsapp.appgallery' },
  { category: '系统工具', name: '华为钱包', bundleName: 'com.huawei.hmos.wallet' },
  { category: '系统工具', name: '花瓣地图', bundleName: 'com.huawei.hmos.maps.app' }
];

export interface CatalogResults {
  items: CatalogAppItem[];
  otherCategoriesOnly: boolean;
}

export function searchCatalog(query: string, category: string): CatalogResults {
  const term = query.trim().toLowerCase();
  const matches = HARMONY_APP_CATALOG.filter((item: CatalogAppItem): boolean =>
    item.name.toLowerCase().includes(term) || item.bundleName.toLowerCase().includes(term));
  const items = category === APP_CATALOG_CATEGORIES[0] ? matches :
    matches.filter((item: CatalogAppItem): boolean => item.category === category);
  return { items, otherCategoriesOnly: items.length === 0 && matches.length > 0 };
}

// A bulk action must never silently select just the first entries that fit.
export function toggleCatalogBundles(current: string[], visible: string[]): string[] | undefined {
  const missing = visible.filter((bundle: string): boolean => !current.includes(bundle));
  if (missing.length === 0) {
    return current.filter((bundle: string): boolean => !visible.includes(bundle));
  }
  return current.length + missing.length > MAX_APP_BUNDLES ? undefined : current.concat(missing);
}

export function findCatalogAppName(bundleName: string): string {
  for (let i = 0; i < HARMONY_APP_CATALOG.length; i++) {
    if (HARMONY_APP_CATALOG[i].bundleName === bundleName) {
      return HARMONY_APP_CATALOG[i].name;
    }
  }
  return '';
}

export function parseBundleNameBatch(raw: string): BundleBatchParseResult {
  const parts = raw.split(/[\s,;]+/);
  const valid: string[] = [];
  const invalid: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const token = parts[i].trim();
    if (token.length === 0) {
      continue;
    }
    if (!isBundleName(token)) {
      invalid.push(token);
      continue;
    }
    if (valid.indexOf(token) < 0 && valid.length < MAX_APP_BUNDLES) {
      valid.push(token);
    }
  }
  return { valid: valid, invalid: invalid };
}