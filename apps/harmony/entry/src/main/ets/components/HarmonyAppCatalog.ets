export interface CatalogAppItem {
  category: string;
  name: string;
  bundleName: string;
}

export const APP_CATALOG_CATEGORIES: string[] = [
  'all',
  'social',
  'finance',
  'media',
  'travel',
  'office',
  'tools'
];

export const HARMONY_APP_CATALOG: CatalogAppItem[] = [
  { category: 'social', name: '微信', bundleName: 'com.tencent.wechat' },
  { category: 'social', name: 'QQ', bundleName: 'com.tencent.mqq' },
  { category: 'social', name: '小红书', bundleName: 'com.xingin.xhs_hos' },
  { category: 'social', name: '微博', bundleName: 'com.sina.weibo.stage' },
  { category: 'social', name: '知乎', bundleName: 'com.zhihu.hmos' },
  { category: 'social', name: '豆瓣', bundleName: 'com.douban.frodo.hm' },
  { category: 'social', name: '贴吧', bundleName: 'com.baidu.tieba.hm' },
  { category: 'finance', name: '支付宝', bundleName: 'com.alipay.mobile.client' },
  { category: 'finance', name: '云闪付', bundleName: 'com.unionpay.hmos.wallet' },
  { category: 'finance', name: '招商银行', bundleName: 'cmb.pb.hmos' },
  { category: 'finance', name: '中国工商银行', bundleName: 'com.icbc.harmonyclient' },
  { category: 'finance', name: '中国建设银行', bundleName: 'com.ccb.harmony' },
  { category: 'finance', name: '中国银行', bundleName: 'com.boc.harmony' },
  { category: 'finance', name: '中国农业银行', bundleName: 'com.abchina.harmony' },
  { category: 'media', name: '哔哩哔哩', bundleName: 'tv.danmaku.bilibilihm' },
  { category: 'media', name: '抖音', bundleName: 'com.ss.hm.ugc.aweme' },
  { category: 'media', name: '快手', bundleName: 'com.kuaishou.hmapp' },
  { category: 'media', name: '爱奇艺', bundleName: 'com.qiyi.video.hmos' },
  { category: 'media', name: '腾讯视频', bundleName: 'com.tencent.videohm' },
  { category: 'media', name: '优酷', bundleName: 'com.youku.hmapp' },
  { category: 'media', name: 'QQ 音乐', bundleName: 'com.tencent.hm.qqmusic' },
  { category: 'media', name: '网易云音乐', bundleName: 'com.netease.cloudmusic.hm' },
  { category: 'travel', name: '淘宝', bundleName: 'com.taobao.taobao4hmos' },
  { category: 'travel', name: '京东', bundleName: 'com.jd.hm.mall' },
  { category: 'travel', name: '拼多多', bundleName: 'com.xunmeng.pinduoduo.hos' },
  { category: 'travel', name: '美团', bundleName: 'com.sankuai.hmeituan' },
  { category: 'travel', name: '饿了么', bundleName: 'me.ele.hmos' },
  { category: 'travel', name: '高德地图', bundleName: 'com.amap.hmapp' },
  { category: 'travel', name: '滴滴出行', bundleName: 'com.sdu.didi.hmos' },
  { category: 'travel', name: '铁路 12306', bundleName: 'com.MobileTicket.hmos' },
  { category: 'office', name: '飞书', bundleName: 'com.ss.feishu.hm' },
  { category: 'office', name: '钉钉', bundleName: 'com.alibaba.dingtalk.hmos' },
  { category: 'office', name: '企业微信', bundleName: 'com.tencent.wework.hmos' },
  { category: 'office', name: 'WPS Office', bundleName: 'cn.wps.moffice_eng.hm' },
  { category: 'office', name: '百度网盘', bundleName: 'com.baidu.hm.netdisk' },
  { category: 'office', name: '阿里云盘', bundleName: 'com.alicloud.databox.hm' },
  { category: 'tools', name: '华为浏览器', bundleName: 'com.huawei.hmos.browser' },
  { category: 'tools', name: '华为应用市场', bundleName: 'com.huawei.hmsapp.appgallery' },
  { category: 'tools', name: '华为钱包', bundleName: 'com.huawei.hmos.wallet' },
  { category: 'tools', name: '花瓣地图', bundleName: 'com.huawei.hmos.maps.app' }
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

export function findCatalogAppName(bundleName: string): string {
  for (let i = 0; i < HARMONY_APP_CATALOG.length; i++) {
    if (HARMONY_APP_CATALOG[i].bundleName === bundleName) {
      return HARMONY_APP_CATALOG[i].name;
    }
  }
  return '';
}
