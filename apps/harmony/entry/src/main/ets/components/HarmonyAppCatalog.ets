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
  { category: 'social', name: '豆瓣', bundleName: 'com.douban.frodo.hap' },
  { category: 'social', name: '百度贴吧', bundleName: 'com.baidu.tiebaapp' },
  { category: 'finance', name: '支付宝', bundleName: 'com.alipay.mobile.client' },
  { category: 'finance', name: '云闪付', bundleName: 'com.unionpay.hmos.wallet' },
  { category: 'finance', name: '招商银行', bundleName: 'com.cmbchina.harmony' },
  { category: 'finance', name: '中国工商银行', bundleName: 'com.icbc.harmonyclient' },
  { category: 'finance', name: '中国建设银行', bundleName: 'com.ccb.mobilebank.hm' },
  { category: 'finance', name: '中国银行', bundleName: 'com.boc.harmony' },
  { category: 'finance', name: '中国农业银行', bundleName: 'com.bankabc.openharmonyapp.release' },
  { category: 'finance', name: '掌上生活', bundleName: 'com.cmbchina.ccc.cmblife' },
  { category: 'finance', name: '东方财富', bundleName: 'com.eastmoney.hmn.berlin' },
  { category: 'finance', name: '同花顺', bundleName: 'com.hexin.hmn.sjcg' },
  { category: 'finance', name: '京东金融', bundleName: 'com.jd.jrapp.hongmeng' },
  { category: 'media', name: '哔哩哔哩', bundleName: 'yylx.danmaku.bili' },
  { category: 'media', name: '抖音', bundleName: 'com.ss.hm.ugc.aweme' },
  { category: 'media', name: '快手', bundleName: 'com.kuaishou.hmapp' },
  { category: 'media', name: '爱奇艺', bundleName: 'com.qiyi.video.hmy' },
  { category: 'media', name: '腾讯视频', bundleName: 'com.tencent.videohm' },
  { category: 'media', name: '优酷', bundleName: 'com.youku.next' },
  { category: 'media', name: 'QQ 音乐', bundleName: 'com.tencent.hm.qqmusic' },
  { category: 'media', name: '网易云音乐', bundleName: 'com.netease.cloudmusic.hm' },
  { category: 'media', name: '今日头条', bundleName: 'com.ss.hm.article.news' },
  { category: 'media', name: '喜马拉雅', bundleName: 'com.ximalaya.ting.xmharmony' },
  { category: 'media', name: '央视频', bundleName: 'com.cctv.yangshipin.app.harmonyp' },
  { category: 'media', name: '微信读书', bundleName: 'com.tencent.weread.hmos' },
  { category: 'media', name: '红果免费短剧', bundleName: 'com.phoenix.read.next' },
  { category: 'media', name: '小宇宙', bundleName: 'app.podcast.cosmos.hongmeng' },
  { category: 'media', name: '华为音乐', bundleName: 'com.huawei.hmsapp.music' },
  { category: 'media', name: '华为视频', bundleName: 'com.huawei.hmsapp.himovie' },
  { category: 'media', name: '华为阅读', bundleName: 'com.huawei.hmsapp.books' },
  { category: 'travel', name: '淘宝', bundleName: 'com.taobao.taobao4hmos' },
  { category: 'travel', name: '京东', bundleName: 'com.jd.hm.mall' },
  { category: 'travel', name: '拼多多', bundleName: 'com.xunmeng.pinduoduo.hos' },
  { category: 'travel', name: '美团', bundleName: 'com.sankuai.hmeituan' },
  { category: 'travel', name: '淘宝闪购（饿了么）', bundleName: 'me.ele.eleme' },
  { category: 'travel', name: '高德地图', bundleName: 'com.amap.hmapp' },
  { category: 'travel', name: '滴滴出行', bundleName: 'com.sdu.didi.hmos.psnger' },
  { category: 'travel', name: '铁路 12306', bundleName: 'com.chinarailway.ticketingHM' },
  { category: 'travel', name: '闲鱼', bundleName: 'com.taobao.idlefish4ohos' },
  { category: 'travel', name: '携程旅行', bundleName: 'com.ctrip.harmonynext' },
  { category: 'travel', name: '美团外卖', bundleName: 'com.meituan.takeaway' },
  { category: 'travel', name: '大众点评', bundleName: 'com.sankuai.dianping' },
  { category: 'travel', name: '百度地图', bundleName: 'com.baidu.hmmap' },
  { category: 'travel', name: '飞猪旅行', bundleName: 'com.fliggy.hmos' },
  { category: 'travel', name: '去哪儿旅行', bundleName: 'com.qunar.hos' },
  { category: 'travel', name: '东方航空', bundleName: 'com.ceair.hos' },
  { category: 'travel', name: '海南航空', bundleName: 'com.hnair.app' },
  { category: 'travel', name: '吉祥航空', bundleName: 'com.juneyaoair.hoharmony' },
  { category: 'travel', name: '厦门航空', bundleName: 'com.xiamenair.ohosapp' },
  { category: 'travel', name: '华为商城', bundleName: 'com.huawei.hmos.vmall' },
  { category: 'travel', name: '鸿蒙智行', bundleName: 'app.huawei.hmos.motor' },
  { category: 'travel', name: '大麦', bundleName: 'cn.damai.hongmeng' },
  { category: 'travel', name: '山姆会员商店', bundleName: 'cn.samsclub.hm.app' },
  { category: 'travel', name: '叮咚买菜', bundleName: 'com.100mi.ddmc' },
  { category: 'travel', name: '京东秒送（达达）', bundleName: 'com.dada.shop.hm' },
  { category: 'travel', name: '哈啰', bundleName: 'com.hellobike.app' },
  { category: 'travel', name: '华住会', bundleName: 'com.htinns.application' },
  { category: 'travel', name: '瑞幸咖啡', bundleName: 'com.lucky.luckincoffee' },
  { category: 'travel', name: '麦当劳', bundleName: 'com.mcdonalds.cma.hm' },
  { category: 'travel', name: '小象超市', bundleName: 'com.meituan.hmaicai' },
  { category: 'travel', name: '盒马', bundleName: 'com.wudaokou.hippo_hmos' },
  { category: 'travel', name: '转转', bundleName: 'com.zhuanzhuan.hmoszz' },
  { category: 'office', name: '飞书', bundleName: 'com.ss.feishu' },
  { category: 'office', name: '钉钉', bundleName: 'com.dingtalk.hmos' },
  { category: 'office', name: '企业微信', bundleName: 'com.tencent.wework.hmos' },
  { category: 'office', name: 'WPS Office', bundleName: 'cn.wps.moffice_eng.hm' },
  { category: 'office', name: '百度网盘', bundleName: 'com.baidu.netdisk.hmos' },
  { category: 'office', name: '阿里云盘', bundleName: 'com.alicloud.databox.hm' },
  { category: 'office', name: 'WPS移动版', bundleName: 'cn.wps.mobileoffice.hap' },
  { category: 'office', name: '腾讯会议', bundleName: 'com.tencent.meeting.app' },
  { category: 'office', name: 'QQ邮箱', bundleName: 'com.tencent.qqmail.hmos' },
  { category: 'office', name: '华为云空间', bundleName: 'com.huawei.hmos.clouddrive' },
  { category: 'office', name: '阿里云', bundleName: 'com.alibaba.aliyunhmos' },
  { category: 'tools', name: '华为浏览器', bundleName: 'com.huawei.hmos.browser' },
  { category: 'tools', name: '华为应用市场', bundleName: 'com.huawei.hmsapp.appgallery' },
  { category: 'tools', name: '华为钱包', bundleName: 'com.huawei.hmos.wallet' },
  { category: 'tools', name: '花瓣地图', bundleName: 'com.huawei.hmos.maps.app' },
  { category: 'tools', name: '豆包', bundleName: 'com.larus.nova.hm' },
  { category: 'tools', name: '千问', bundleName: 'com.aliyun.tongyi4ohos' },
  { category: 'tools', name: 'Kimi', bundleName: 'com.hos.moonshot.kimichat' },
  { category: 'tools', name: '个人所得税', bundleName: 'cn.gov.tax.its.hm' },
  { category: 'tools', name: '交管12123', bundleName: 'com.tmri.app.harmony12123' },
  { category: 'tools', name: '中国联通', bundleName: 'com.sinovatech.unicom.ha' },
  { category: 'tools', name: '微信输入法', bundleName: 'com.tencent.wetype.hmos' },
  { category: 'tools', name: '智慧生活', bundleName: 'com.huawei.hmos.ailife' },
  { category: 'tools', name: '华为运动健康', bundleName: 'com.huawei.hmos.health' },
  { category: 'tools', name: '华为天气', bundleName: 'com.huawei.hmsapp.totemweather' },
  { category: 'tools', name: '丁香医生', bundleName: 'cn.dxy.aspirin' },
  { category: 'tools', name: '小艺输入法', bundleName: 'com.huawei.hmos.inputmethod' },
  { category: 'tools', name: '下厨房', bundleName: 'com.xiachufang.recipe' }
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
