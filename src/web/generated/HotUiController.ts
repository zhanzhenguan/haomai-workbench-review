// @ts-nocheck
// Approved prototype presentation only. Real controllers supply every business action.
class UiState { props={};state={};onChange=()=>{};setState(p){Object.assign(this.state,typeof p==='function'?p(this.state):p);this.onChange();} }

export class HotUiController extends UiState {
  benchmarkData(){return {"items":[{"id":"b1","img":"t4","vid":"t4","title":"膝盖一上楼就咔咔响的，听我说完这一条","author":"健康老李","plat":"抖音","product":"骨胶原","st":{"l":"2.1万","s":"8,640","f":"1.6万","c":"794"},"sh":8640,"cnt":3,"imit":5,"hits":2,"best":"1.2万","by":"同事5","grp":"爆发组","when":"11-01","days":0,"dur":"0:58","why":"开头一句话就戳中爸妈的痛处，后面全是“我妈”的变化","text":"膝盖一上楼就咔咔响的，听我说完这一条。\n我妈以前也这样，上个楼要歇两回。\n后来我天天给她冲一杯骨胶原，早上一杯晚上一杯。\n一罐能喝一个月，口感淡淡的，不腥。\n现在她每天下楼跳广场舞，比我还能走。\n家里有老人的，赶紧给安排上。","others":["同事2","同事8"],"done":[{"p":"同事3 → 修正骨胶原维D","a":"样例1602 · 10-30 发","n":"播放 1.2万","hot":true},{"p":"同事6 → 药知堂骨胶原","a":"懂车小陆分享 · 10-31 发","n":"播放 860"},{"p":"同事9 → 诺特兰德骨胶原","a":"写好了，还没发","n":""}]},{"id":"b2","img":"t13","vid":"t13","title":"肚子胀、上厕所费劲的，早上空腹试试这个","author":"肠道管家阿梅","plat":"视频号","product":"益生菌","st":{"l":"3,420","s":"1.2万","f":"2,180","c":"316"},"st2":{"l":"3,980","s":"1.4万","f":"2,560","c":"341"},"up":"今天 06:40","sh":14000,"cnt":1,"imit":2,"hits":1,"best":"9,860","by":"同事2","grp":"启航组","when":"10-31","days":1,"dur":"0:47","why":"","text":"肚子胀、上厕所费劲的，早上空腹试试这个。\n一条倒进温水里，没什么味道。\n我自己喝了半个月，早上起来肚子轻快多了。\n家里老人小孩都能喝，一盒三十条。\n下面小黄车，先拍一盒试试。","others":[],"done":[{"p":"同事4 → 诺特兰德益生菌","a":"安然好物号 · 10-31 发","n":"播放 9,860","hot":true}]},{"id":"b3","img":"t6","vid":"","title":"天天看手机、眼睛发干的，一定要看完","author":"护眼小课堂","plat":"视频号","product":"叶黄素","st":{"l":"8,960","s":"6,012","f":"5,400","c":"402"},"st2":{"l":"9,120","s":"6,100","f":"5,480","c":"410"},"up":"今天 06:40","sh":6100,"cnt":2,"imit":0,"hits":0,"by":"同事3","grp":"爆发组","when":"11-01","days":0,"dur":"0:52","why":"","text":"天天看手机、眼睛发干的，一定要看完。\n我上班对着电脑八个小时，下午眼睛就睁不开。\n现在每天嚼两片叶黄素，酸酸甜甜的跟吃糖一样。\n一瓶六十片，够吃一个月。\n爸妈刷手机也多，顺手给他们也带一瓶。","others":["同事7"],"mine":true,"done":[]},{"id":"b4","img":"t5","vid":"t5","title":"半夜两三点醒了就睡不着的，听我说","author":"睡个好觉","plat":"抖音","product":"酸枣仁","st":{"l":"5.6万","s":"2.3万","f":"4.1万","c":"2,316"},"sh":23000,"cnt":4,"imit":9,"hits":3,"best":"2.6万","by":"同事8","grp":"爆发组","when":"10-29","days":3,"dur":"0:41","why":"很短，四十秒，一句废话都没有","text":"半夜两三点醒了就睡不着的，听我说。\n以前我躺床上翻来覆去，第二天一点精神都没有。\n后来睡前含两片酸枣仁，甜甜的。\n现在一觉能到天亮。\n睡不好的人，真的可以试试。","others":["同事2","同事5","同事11"],"done":[{"p":"同事1 → 修正酸枣仁","a":"青禾生活号 · 10-30 发","n":"播放 2.6万","hot":true},{"p":"同事5 → 修正酸枣仁","a":"样例1602 · 10-31 发","n":"播放 4,300","hot":true},{"p":"同事12 → 仁和酸枣仁粉","a":"启航好物 · 10-31 发","n":"播放 3,100","hot":true}]},{"id":"b5","img":"t7","vid":"","title":"一盖洗一大盆，衣领袖口不用搓","author":"居家好物铺","plat":"视频号","product":"洗衣液","st":{"l":"1,240","s":"3,880","f":"960","c":"88"},"st2":{"l":"1,300","s":"4,020","f":"1,010","c":"92"},"up":"今天 06:40","sh":4020,"cnt":1,"imit":1,"hits":0,"by":"同事4","grp":"爆发组","when":"10-30","days":2,"dur":"0:36","why":"","text":"一盖洗一大盆，衣领袖口不用搓。\n质地很浓稠，倒出来是拉丝的。\n味道是淡淡的花香，晾干了还有。\n一大桶能用三个月，比超市的划算多了。","others":[],"done":[{"p":"同事4 → 活力28洗衣液","a":"姐妹们的日常生活 · 10-31 发","n":"播放 410"}]},{"id":"b6","img":"t10","vid":"t10","title":"爸妈这个年纪，钙一定要补对","author":"银发生活馆","plat":"视频号","product":"骨胶原","st":{"l":"6,700","s":"9,210","f":"4,330","c":"560"},"st2":{"l":"6,900","s":"9,640","f":"4,500","c":"574"},"up":"今天 06:40","sh":9640,"cnt":2,"imit":3,"hits":1,"best":"5,200","by":"同事11","grp":"启航组","when":"10-28","days":4,"dur":"1:04","why":"讲“怎么挑”，像在教人，不像在卖","text":"爸妈这个年纪，钙一定要补对。\n不是随便买一瓶就行，要看里面有没有维D。\n这个骨胶原钙维D，一天两片，饭后吃。\n我爸吃了三个月，现在天天去公园走两圈。","others":["同事3"],"done":[{"p":"同事3 → 修正骨胶原钙维D","a":"姐妹们的日常生活 · 10-29 发","n":"播放 5,200","hot":true}]},{"id":"b7","img":"a1","vid":"a1","title":"嗓子干、老想清嗓子的，冬天备一瓶","author":"老中医说","plat":"抖音","product":"秋梨膏","st":{"l":"1.8万","s":"5,320","f":"1.1万","c":"903"},"sh":5320,"cnt":1,"imit":0,"hits":0,"by":"同事6","grp":"爆发组","when":"10-31","days":1,"dur":"0:33","why":"","text":"嗓子干、老想清嗓子的，冬天备一瓶。\n挖一勺用温水冲开，甜丝丝的。\n我们办公室人手一瓶，说话多的人最需要。","others":[],"done":[]},{"id":"b8","img":"t3","vid":"t3","title":"这袋牛肉丸，孩子一顿能吃八个","author":"潮汕阿明","plat":"视频号","product":"牛肉丸","st":{"l":"2,060","s":"2,940","f":"1,320","c":"190"},"st2":{"l":"2,110","s":"3,010","f":"1,350","c":"192"},"up":"今天 06:40","sh":3010,"cnt":1,"imit":1,"hits":0,"by":"同事10","grp":"启航组","when":"10-27","days":5,"dur":"0:51","why":"","text":"这袋牛肉丸，孩子一顿能吃八个。\n手打的，咬下去会弹牙。\n煮汤、火锅、关东煮都行，十分钟上桌。","others":[],"done":[{"p":"同事10 → 牛友约牛肉丸","a":"启航美食 · 10-28 发","n":"播放 230"}]},{"id":"b9","img":"a3","vid":"a3","title":"四十岁以后，鱼油要这样挑","author":"营养师小周","plat":"抖音","product":"鱼油","st":{"l":"9,400","s":"3,100","f":"7,800","c":"612"},"sh":3100,"cnt":2,"imit":2,"hits":0,"by":"同事5","grp":"爆发组","when":"10-26","days":6,"dur":"1:10","why":"","text":"四十岁以后，鱼油要这样挑。\n第一看含量，第二看是不是小粒好咽。\n这款一粒就够，没有鱼腥味。\n我给我爸妈一人买了一瓶。","others":["同事9"],"done":[{"p":"同事5 → 修正Omega-3鱼油","a":"安然生活号 · 10-27 发","n":"播放 640"}]},{"id":"b10","img":"t12","vid":"","title":"晚上睡觉脚冰凉的，贴一片再睡","author":"暖暖好物","plat":"视频号","product":"足贴","st":{"l":"4,410","s":"7,020","f":"3,050","c":"265"},"st2":{"l":"4,600","s":"7,390","f":"3,190","c":"271"},"up":"今天 06:40","sh":7390,"cnt":1,"imit":0,"hits":0,"by":"同事12","grp":"启航组","when":"10-30","days":2,"dur":"0:29","why":"","text":"晚上睡觉脚冰凉的，贴一片再睡。\n一会儿就暖起来了，一晚上都热乎。\n冬天给爸妈备一盒，他们最需要。","others":[],"done":[]},{"id":"b11","img":"t11","vid":"t11","title":"（拖进来的视频，没有标题）","author":"","plat":"拖进来的","product":"","sh":0,"cnt":1,"imit":0,"hits":0,"by":"同事3","grp":"爆发组","when":"11-01","days":0,"dur":"0:44","why":"","text":"今天这袋是潮汕来的。\n一袋三十颗，冻在冰箱里随吃随煮。\n早上煮一碗面放几颗，孩子吃得干干净净。","others":[],"mine":true,"done":[]},{"id":"b12","img":"t9","vid":"t9","title":"经常应酬的朋友，包里备上这一瓶","author":"跑业务的阿杰","plat":"视频号","product":"水飞蓟","st":{"l":"3,330","s":"4,880","f":"2,600","c":"233"},"st2":{"l":"3,410","s":"5,010","f":"2,660","c":"236"},"up":"今天 06:40","sh":5010,"cnt":1,"imit":1,"hits":0,"by":"同事2","grp":"启航组","when":"10-25","days":7,"dur":"0:55","why":"","text":"经常应酬的朋友，包里备上这一瓶。\n一天两粒，饭后吃，小小一粒好咽。\n我老公跑业务，酒局多，现在出门前都记得带上。","others":[],"done":[{"p":"同事7 → 修正水飞蓟","a":"写好了，还没发","n":""}]}],"festivals":[{"id":"f1","name":"立冬","date":"11 月 7 日 · 周六","left":6,"kind":"节气","soon":true,"theme":"立冬进补：天冷了，提醒爸妈补钙、护关节。","prods":["骨胶原","鱼油","护膝贴"]},{"id":"f2","name":"双十一","date":"11 月 11 日 · 周三","left":10,"kind":"电商节","theme":"囤货：“趁双十一给爸妈囤一点”，一次买够一个疗程的量。","prods":["骨胶原","益生菌","洗衣液"]},{"id":"f3","name":"小雪","date":"11 月 22 日 · 周日","left":21,"kind":"节气","theme":"天干，嗓子干、皮肤干。","prods":["秋梨膏","胖大海罗汉果茶"]},{"id":"f4","name":"感恩节","date":"11 月 26 日 · 周四","left":25,"kind":"节日","theme":"谢谢爸妈，送一份心意。","prods":["骨胶原","鱼油","多维"]},{"id":"f5","name":"大雪","date":"12 月 7 日 · 周一","left":36,"kind":"节气","theme":"最冷的时候，手脚凉、膝盖怕冷。","prods":["足贴","护膝贴"]},{"id":"f6","name":"双十二","date":"12 月 12 日 · 周六","left":41,"kind":"电商节","theme":"年底最后一次大促，囤过冬的。","prods":["骨胶原","洗衣液","牛肉丸"]},{"id":"f7","name":"冬至","date":"12 月 22 日 · 周二","left":51,"kind":"节气","theme":"冬至进补；一年里夜最长，睡不好的人最难熬。","prods":["骨胶原","酸枣仁"]}],"products":["骨胶原","益生菌","酸枣仁","叶黄素","鱼油","多维","秋梨膏","胖大海罗汉果茶","洗衣液","漱口水","牛肉丸","足贴","护膝贴","除螨","水飞蓟","葛根"],"samples":{"new":{"img":"a2","plat":"抖音","author":"养生堂王姐","title":"早上起来手指头发僵的，听我一句劝","st":{"l":"1.3万","s":"4,210","f":"9,800","c":"588"},"product":"骨胶原","text":"早上起来手指头发僵的，听我一句劝。\n我们这个年纪，骨头和关节都要早点照顾。\n我现在每天一杯骨胶原，冲着跟喝牛奶一样。\n一罐吃一个月，不贵。\n给自己，也给爸妈带一罐。","dur":"0:49"},"unk":{"img":"t2","plat":"视频号","author":"好物分享官","title":"这个我家一直在用，你们自己看","st":{"l":"2,880","s":"1,960","f":"1,020","c":"144"},"product":"","text":"这个我家一直在用，你们自己看。\n用了三年了，回购了不知道多少次。\n小孩老人都能用，没什么味道。\n今天直播间价格最低，错过就没了。","dur":"0:38"},"file":{"img":"t14","plat":"拖进来的","author":"","title":"（拖进来的视频，没有标题）","st":null,"product":"牛肉丸","text":"这袋牛肉丸，孩子一顿能吃八个。\n手打的，咬下去会弹牙。\n煮汤、火锅、关东煮都行，十分钟上桌。","dur":"0:31"}},"rank":[{"n":"同事5","g":"爆发组","im":23,"v":11,"h":4,"p":"3.2万","pn":32000},{"n":"同事2","g":"启航组","im":18,"v":9,"h":3,"p":"2.7万","pn":27000},{"n":"同事8","g":"爆发组","im":15,"v":6,"h":3,"p":"3.6万","pn":36000},{"n":"同事3（我）","g":"爆发组","im":9,"v":4,"h":1,"p":"1.2万","pn":12000},{"n":"同事11","g":"启航组","im":7,"v":3,"h":1,"p":"5,600","pn":5600},{"n":"同事6","g":"爆发组","im":4,"v":2,"h":0,"p":"1,100","pn":1100}],"festivalRows":[{"id":"lidong","name":"立冬","kind":"节气","rule":"term:立冬","lead":7,"remind":true,"theme":"立冬进补：天冷了，提醒爸妈补钙、护关节。","products":["骨胶原","鱼油","护膝贴"],"date":"11-07","order":"2026-11-07"},{"id":"d1111","name":"双十一","kind":"电商节","rule":"fixed:11-11","lead":7,"remind":true,"theme":"囤货：“趁双十一给爸妈囤一点”，一次买够一个疗程。","products":["骨胶原","益生菌","洗衣液"],"date":"11-11","order":"2026-11-11"},{"id":"xiaoxue","name":"小雪","kind":"节气","rule":"term:小雪","lead":7,"remind":false,"theme":"天干，嗓子干、皮肤干。","products":["秋梨膏","胖大海罗汉果茶"],"date":"11-22","order":"2026-11-22"},{"id":"ganenjie","name":"感恩节","kind":"节日","rule":"nth:11-4-4","lead":7,"remind":true,"theme":"谢谢爸妈，送一份心意。","products":["骨胶原","鱼油","多维"],"date":"11-26","order":"2026-11-26"},{"id":"daxue","name":"大雪","kind":"节气","rule":"term:大雪","lead":7,"remind":false,"theme":"最冷的时候，手脚凉、膝盖怕冷。","products":["足贴","护膝贴"],"date":"12-07","order":"2026-12-07"},{"id":"d1212","name":"双十二","kind":"电商节","rule":"fixed:12-12","lead":7,"remind":true,"theme":"年底最后一次大促，囤过冬的。","products":["骨胶原","洗衣液","牛肉丸"],"date":"12-12","order":"2026-12-12"},{"id":"dongzhi","name":"冬至","kind":"节气","rule":"term:冬至","lead":7,"remind":true,"theme":"冬至进补；一年里夜最长，睡不好的人最难熬。","products":["骨胶原","酸枣仁"],"date":"12-22","order":"2026-12-22"},{"id":"shengdan","name":"平安夜、圣诞","kind":"节日","rule":"fixed:12-24","lead":7,"remind":false,"theme":"年轻人送礼。","products":[],"date":"12-24","order":"2026-12-24"},{"id":"yuandan","name":"元旦","kind":"节日","rule":"fixed:1-1","lead":7,"remind":true,"theme":"新年新开始，给家人备一份健康。","products":["骨胶原","多维"],"date":"明年的 01-01","order":"2027-01-01"},{"id":"xiaohan","name":"小寒","kind":"节气","rule":"term:小寒","lead":7,"remind":false,"theme":"开始最冷，手脚凉、膝盖怕冷。","products":["足贴","护膝贴"],"date":"明年的 01-05","order":"2027-01-05"},{"id":"laba","name":"腊八（年货节开始）","kind":"传统节日","rule":"lunar:12-8","lead":7,"remind":true,"theme":"喝腊八粥，年味开始；各平台年货节差不多这时候开始，囤年货、给爸妈备年礼。","products":["骨胶原","鱼油","牛肉丸"],"date":"明年的 01-15","order":"2027-01-15"},{"id":"dahan","name":"大寒","kind":"节气","rule":"term:大寒","lead":7,"remind":true,"theme":"一年最冷的时候，也快过年了：给爸妈备点暖身、补身的。","products":["足贴","护膝贴","骨胶原"],"date":"明年的 01-20","order":"2027-01-20"},{"id":"xiaonian","name":"小年","kind":"传统节日","rule":"lunar:12-23","lead":7,"remind":false,"theme":"北方腊月廿三、南方廿四；大扫除、准备回家。","products":["洗衣液","除螨"],"date":"明年的 01-30","order":"2027-01-30"},{"id":"lichun","name":"立春","kind":"节气","rule":"term:立春","lead":7,"remind":true,"theme":"换季，春天养肝、调肠胃。","products":["水飞蓟","益生菌"],"date":"明年的 02-04","order":"2027-02-04"},{"id":"chuxi","name":"除夕","kind":"传统节日","rule":"lunar:eve","lead":7,"remind":false,"theme":"年夜饭、一家团圆。","products":["牛肉丸"],"date":"明年的 02-05","order":"2027-02-05"},{"id":"chunjie","name":"春节","kind":"传统节日","rule":"lunar:1-1","lead":7,"remind":true,"theme":"回家过年，给爸妈带年礼；送长辈最体面的就是健康。","products":["骨胶原","鱼油","多维"],"date":"明年的 02-06","order":"2027-02-06"},{"id":"qingrenjie","name":"情人节","kind":"节日","rule":"fixed:2-14","lead":7,"remind":false,"theme":"送她一份心意。","products":["美白"],"date":"明年的 02-14","order":"2027-02-14"},{"id":"yushui","name":"雨水","kind":"节气","rule":"term:雨水","lead":7,"remind":false,"theme":"雨多湿气重，人容易发沉。","products":["益生菌"],"date":"明年的 02-19","order":"2027-02-19"},{"id":"yuanxiao","name":"元宵","kind":"传统节日","rule":"lunar:1-15","lead":7,"remind":false,"theme":"年过完了，吃多了、作息乱了，调回来。","products":["益生菌"],"date":"明年的 02-20","order":"2027-02-20"},{"id":"jingzhe","name":"惊蛰","kind":"节气","rule":"term:惊蛰","lead":7,"remind":false,"theme":"天暖虫醒，家里除螨、换季清洁。","products":["除螨"],"date":"明年的 03-06","order":"2027-03-06"},{"id":"funvjie","name":"妇女节（三八节大促）","kind":"节日","rule":"fixed:3-8","lead":7,"remind":true,"theme":"给妈妈、老婆、自己买一份；平台三八节大促。","products":["骨胶原","美白","叶黄素"],"date":"明年的 03-08","order":"2027-03-08"},{"id":"chunfen","name":"春分","kind":"节气","rule":"term:春分","lead":7,"remind":false,"theme":"昼夜一样长，作息调回来，睡个好觉。","products":["酸枣仁"],"date":"明年的 03-21","order":"2027-03-21"},{"id":"shuimianri","name":"世界睡眠日","kind":"健康日","rule":"fixed:3-21","lead":7,"remind":true,"theme":"睡不好的人借这一天说。","products":["酸枣仁","睡眠眼罩"],"date":"明年的 03-21","order":"2027-03-21"},{"id":"qingming","name":"清明","kind":"节气","rule":"term:清明","lead":7,"remind":false,"theme":"回家扫墓、看看爸妈。","products":["骨胶原","鱼油"],"date":"明年的 04-05","order":"2027-04-05"},{"id":"guyu","name":"谷雨","kind":"节气","rule":"term:谷雨","lead":7,"remind":false,"theme":"春天最后一个节气，湿气重。","products":["益生菌"],"date":"明年的 04-20","order":"2027-04-20"},{"id":"laodongjie","name":"劳动节","kind":"节日","rule":"fixed:5-1","lead":7,"remind":false,"theme":"放假回家、出门玩。","products":["叶黄素"],"date":"明年的 05-01","order":"2027-05-01"},{"id":"lixia","name":"立夏","kind":"节气","rule":"term:立夏","lead":7,"remind":true,"theme":"天热了，出汗多、胃口差、夜里睡不好。","products":["酸枣仁","止汗露","益生菌"],"date":"明年的 05-06","order":"2027-05-06"},{"id":"muqinjie","name":"母亲节","kind":"节日","rule":"nth:5-2-0","lead":7,"remind":true,"theme":"给妈妈的礼：补骨头、睡好觉。","products":["骨胶原","酸枣仁","鱼油"],"date":"明年的 05-09","order":"2027-05-09"},{"id":"d520","name":"520","kind":"电商节","rule":"fixed:5-20","lead":7,"remind":false,"theme":"表白日，送她。","products":["美白"],"date":"明年的 05-20","order":"2027-05-20"},{"id":"xiaoman","name":"小满","kind":"节气","rule":"term:小满","lead":7,"remind":false,"theme":"湿热天，衣服容易有味。","products":["洗衣液"],"date":"明年的 05-21","order":"2027-05-21"},{"id":"mangzhong","name":"芒种","kind":"节气","rule":"term:芒种","lead":7,"remind":false,"theme":"最忙的时候，人累、睡不够。","products":["酸枣仁","多维"],"date":"明年的 06-06","order":"2027-06-06"},{"id":"aiyanri","name":"全国爱眼日","kind":"健康日","rule":"fixed:6-6","lead":7,"remind":true,"theme":"天天看手机、眼睛干。","products":["叶黄素"],"date":"明年的 06-06","order":"2027-06-06"},{"id":"duanwu","name":"端午","kind":"传统节日","rule":"lunar:5-5","lead":7,"remind":true,"theme":"粽子吃多了肠胃负担重；回家看爸妈。","products":["益生菌","骨胶原"],"date":"明年的 06-09","order":"2027-06-09"},{"id":"d618","name":"618","kind":"电商节","rule":"fixed:6-18","lead":7,"remind":true,"theme":"年中大促，囤一个疗程的量。","products":["骨胶原","益生菌","洗衣液"],"date":"明年的 06-18","order":"2027-06-18"},{"id":"fuqinjie","name":"父亲节","kind":"节日","rule":"nth:6-3-0","lead":7,"remind":true,"theme":"给爸爸的礼：应酬多、腿脚、眼睛。","products":["水飞蓟","骨胶原","鱼油"],"date":"明年的 06-20","order":"2027-06-20"},{"id":"xiazhi","name":"夏至","kind":"节气","rule":"term:夏至","lead":7,"remind":true,"theme":"一年白天最长，晚上热得睡不着。","products":["酸枣仁","睡眠眼罩"],"date":"明年的 06-21","order":"2027-06-21"},{"id":"xiaoshu","name":"小暑","kind":"节气","rule":"term:小暑","lead":7,"remind":false,"theme":"热起来了，出汗多。","products":["止汗露","洗衣液"],"date":"明年的 07-07","order":"2027-07-07"},{"id":"rufu","name":"入伏","kind":"节气","rule":"fu:1","lead":7,"remind":true,"theme":"三伏天开始，最热最闷：出汗、没胃口、睡不好。","products":["酸枣仁","止汗露","益生菌"],"date":"明年的 07-20","order":"2027-07-20"},{"id":"dashu","name":"大暑","kind":"节气","rule":"term:大暑","lead":7,"remind":false,"theme":"最热的时候，空调房里一待一天。","products":["叶黄素","益生菌"],"date":"明年的 07-23","order":"2027-07-23"},{"id":"liqiu","name":"立秋","kind":"节气","rule":"term:立秋","lead":7,"remind":true,"theme":"贴秋膘、秋燥开始，嗓子干。","products":["秋梨膏","胖大海罗汉果茶"],"date":"明年的 08-08","order":"2027-08-08"},{"id":"qixi","name":"七夕","kind":"传统节日","rule":"lunar:7-7","lead":7,"remind":true,"theme":"送她一份心意，好气色从里到外。","products":["美白","叶黄素"],"date":"明年的 08-08","order":"2027-08-08"},{"id":"chushu","name":"处暑","kind":"节气","rule":"term:处暑","lead":7,"remind":false,"theme":"早晚凉了，换季。","products":["多维"],"date":"明年的 08-23","order":"2027-08-23"},{"id":"bailu","name":"白露","kind":"节气","rule":"term:白露","lead":7,"remind":true,"theme":"秋燥最明显：嗓子干、皮肤干。","products":["秋梨膏","胖大海罗汉果茶"],"date":"明年的 09-08","order":"2027-09-08"},{"id":"jiaoshijie","name":"教师节","kind":"节日","rule":"fixed:9-10","lead":7,"remind":true,"theme":"老师说话多、嗓子累。","products":["胖大海罗汉果茶","秋梨膏"],"date":"明年的 09-10","order":"2027-09-10"},{"id":"zhongqiu","name":"中秋","kind":"传统节日","rule":"lunar:8-15","lead":7,"remind":true,"theme":"团圆、送礼，给爸妈带一份健康礼。","products":["骨胶原","鱼油","多维"],"date":"明年的 09-15","order":"2027-09-15"},{"id":"aiyari","name":"全国爱牙日","kind":"健康日","rule":"fixed:9-20","lead":7,"remind":true,"theme":"口气、牙龈。","products":["漱口水"],"date":"明年的 09-20","order":"2027-09-20"},{"id":"qiufen","name":"秋分","kind":"节气","rule":"term:秋分","lead":7,"remind":false,"theme":"昼夜一样长，秋燥。","products":["秋梨膏"],"date":"明年的 09-23","order":"2027-09-23"},{"id":"guoqing","name":"国庆","kind":"节日","rule":"fixed:10-1","lead":7,"remind":true,"theme":"长假回家看爸妈，带一份健康礼。","products":["骨胶原","鱼油"],"date":"明年的 10-01","order":"2027-10-01"},{"id":"hanlu","name":"寒露","kind":"节气","rule":"term:寒露","lead":7,"remind":false,"theme":"天凉了，膝盖、关节怕冷。","products":["骨胶原","护膝贴"],"date":"明年的 10-08","order":"2027-10-08"},{"id":"chongyang","name":"重阳","kind":"传统节日","rule":"lunar:9-9","lead":7,"remind":true,"theme":"敬老节：给爸妈补骨头、睡好觉、看得清。","products":["骨胶原","酸枣仁","叶黄素","鱼油"],"date":"明年的 10-08","order":"2027-10-08"},{"id":"gusongri","name":"世界骨质疏松日","kind":"健康日","rule":"fixed:10-20","lead":7,"remind":true,"theme":"爸妈这个年纪，钙要补对。","products":["骨胶原"],"date":"明年的 10-20","order":"2027-10-20"},{"id":"shuangjiang","name":"霜降","kind":"节气","rule":"term:霜降","lead":7,"remind":true,"theme":"秋天最后一个节气，开始进补。","products":["骨胶原","鱼油"],"date":"明年的 10-23","order":"2027-10-23"}]};}
  benchmarkItems(){const d=this.benchmarkData();return this.state.benchmarks||d.items;}
  openBenchmark(id){this.setState({benchmarkModal:'detail',benchmarkId:id,benchmarkEditProduct:false,benchmarkEditText:false});}
  imitateBenchmark(id){
    if(!this.newChat){this.say('请在好麦里打开这条对标仿写');return;}
    const key='benchmark:'+id,all=this.chats();
    this.setState({chats:{...all,[key]:all[key]||this.newChat(false)},chatId:key,sheet:'chat',benchmarkModal:null});
  }
  benchmarkValues(role){
    const s=this.state,d=this.benchmarkData(),member=role==='Hot',extract=role==='Extract',leader=role==='Leader',admin=role==='Admin';
    const set=patch=>this.setState(patch),close=()=>set({benchmarkModal:null,festivalId:null,sheet:null,drawer:null,preview:null,assign:null,pick:null});
    const image=x=>'/demo/缩略图/'+x.img+'.jpg',items=this.benchmarkItems();
    const raw=items.find(x=>x.id===s.benchmarkId)||items[0];
    const assigning=id=>{const b=items.find(x=>x.id===id);set({assign:1,benchmarkAssign:id,pick:null,benchmarkModal:null});};
    const shaped=x=>({...x,img:image(x),authorLine:x.author?x.author+' · '+x.plat:'拖进来的视频',many:x.cnt>1,mobileStatTag:x.plat==='拖进来的'?'拖进来的':'转发 '+((x.st2||x.st||{}).s||'—'),productLabel:x.product||(x.mine?'还没选产品':'没认出产品'),productClass:x.product?'':'line noprod',useLabel:x.hits?'仿出 '+x.hits+' 条爆款':x.imit?'仿写过 '+x.imit+' 次':'',statTag:x.plat==='拖进来的'?'拖进来的':x.plat+' · 转发 '+((x.st2||x.st||{}).s||'—'),assigned:member&&x.id==='b1',collectorLine:x.by+'（'+x.grp+'）'+x.when+' 先收'+(x.others?.length?' · 后来 '+x.others.join('、')+' 也收了':''),primary:leader?'派人仿写':admin?'改产品':'仿写',secondary:leader?(x.plat==='拖进来的'?'没有原链接':'打开原视频'):admin?'删掉':'下载',open:()=>this.openBenchmark(x.id),act:()=>leader?assigning(x.id):admin?this.openBenchmark(x.id):this.imitateBenchmark(x.id),second:()=>this.say(admin?'这条已删除':leader?'会打开原视频':'视频已交给提取台下载'),hasStats:!!x.st,current:x.st2||null,statsNote:x.plat==='拖进来的'?'拖进来的视频没有原链接，没有点赞转发这些数。':x.st2?'视频号的每天自动更新一次 · '+x.up+' 更新的':'抖音的只记收的时候的数',canDelete:leader||admin||x.mine,deleteLabel:x.others?.length&&member?'不收了':'删掉',done:(x.done||[]).map(r=>({...r,cls:r.hot?'gink':''}))});
    const detail={...shaped(raw),canEdit:true,remoteOnly:true},scope=s.benchmarkScope||'全公司';
    let filtered=items.filter(x=>!s.benchmarkQuery||(x.title+x.author+x.text).includes(s.benchmarkQuery));
    if(scope==='本组收的')filtered=filtered.filter(x=>x.grp==='爆发组');if(scope==='我收的')filtered=filtered.filter(x=>x.mine);
    for(const [k,key]of[['product','product'],['platform','plat']])if(s['benchmark_'+k]&&s['benchmark_'+k]!=='全部')filtered=filtered.filter(x=>x[key]===s['benchmark_'+k]);
    if(s.benchmark_time==='近 7 天')filtered=filtered.filter(x=>x.days<=6);
    if(s.benchmark_sort==='转发最多')filtered.sort((a,b)=>b.sh-a.sh);else if(s.benchmark_sort==='被仿写最多')filtered.sort((a,b)=>b.imit-a.imit);else if(s.benchmark_sort==='仿出爆款的')filtered.sort((a,b)=>b.hits-a.hits);else filtered.sort((a,b)=>a.days-b.days);
    const festivals=d.festivals,festival=festivals.find(f=>f.id===s.festivalId)||festivals[0];
    if(s.benchmarkFestival)filtered=filtered.filter(x=>festivals.find(f=>f.id===s.benchmarkFestival)?.prods.includes(x.product));
    const res=s.collectResult||d.samples.new,step=s.collectStep||'input';
    const begin=()=>{set({collectStep:'busy'});setTimeout(()=>set({collectStep:s.collectScenario==='duplicate'?'duplicate':'result',collectResult:d.samples[s.collectScenario==='unknown'?'unk':s.collectMode==='file'?'file':'new']}),900);};
    const products=d.products.map(name=>({name,cls:res.product===name?'on':'',pick:()=>set({collectResult:{...res,product:name},collectFix:false})}));
    const assignData=items.find(x=>x.id===s.benchmarkAssign);
    const ranking=d.rank.slice().sort(s.rankBy==='plays'?(a,b)=>b.pn-a.pn:(a,b)=>b.im-a.im).map((r,k)=>({...r,place:k+1,cls:k===0?'first':''}));
    const batchRows=s.benchmarkBatch||d.samples&&[d.samples.new,d.samples.unk,d.samples.new];
    const rows=(s.festivalRows||d.festivalRows).map(f=>({...f,products:f.products.map(name=>({name})),noProducts:!f.products.length,date:f.date||f.rule,source:f.source||'AI 配的',on:f.remind,onClass:f.remind?'on':'',editing:s.editFestival===f.id,choices:d.products.map(name=>({name,cls:f.products.includes(name)?'on':'',pick:()=>{const all=(s.festivalRows||d.festivalRows).map(x=>x.id===f.id?{...x,products:x.products.includes(name)?x.products.filter(p=>p!==name):x.products.concat(name),source:'你改的'}:x);set({festivalRows:all});}})),changeLead:()=>set({festivalRows:(s.festivalRows||d.festivalRows).map(x=>x.id===f.id?{...x,lead:[3,5,7,10,14][([3,5,7,10,14].indexOf(x.lead)+1)%5]}:x)}),editProducts:()=>set({editFestival:s.editFestival===f.id?null:f.id}),toggle:()=>set({festivalRows:(s.festivalRows||d.festivalRows).map(x=>x.id===f.id?{...x,remind:!x.remind}:x)})}));
    return {benchmarkTotal:'1,286',festivalReminders:[{title:'立冬还有 6 天，该备片了',products:'适合：骨胶原、鱼油、护膝贴 · 对标库里有 3 条',open:()=>set({dashboardPage:'hot',benchmarkTab:'lib',benchmarkFestival:'f1'})}],closeAll:close,stopProp:ev=>ev.stopPropagation(),benchmarkCanCollect:member,benchmarkCanUseFestival:!admin,benchmarkShowPrimary:!admin,benchmarkHasScopes:!admin,festivalStrip:festivals.map(f=>({...f,cls:(f.soon?'soon ':'')+(s.festivalId===f.id?'open':''),open:()=>set({festivalId:s.festivalId===f.id?null:f.id})})),festivalOpen:!!s.festivalId,festival:{...festival,products:festival.prods.map(name=>({name}))},useFestival:()=>set({hTab:'lib',benchmarkTab:'lib',benchmarkFestival:festival.id,festivalId:null}),benchmarkCards:filtered.map(shaped),benchmarkEmpty:!filtered.length,benchmarkQuery:s.benchmarkQuery||'',setBenchmarkQuery:ev=>set({benchmarkQuery:ev.target.value}),benchmarkScopes:(leader?['全公司','本组收的']:['全公司','本组收的','我收的']).map(label=>({label,cls:scope===label?'on':'',pick:()=>set({benchmarkScope:label})})),benchmarkFilters:[['product','产品',['全部',...d.products]],['platform','平台',['全部','视频号','抖音','拖进来的']],['time','时间',['近 7 天','近 30 天','全部']],['sort','排序',['最新收的','转发最多','被仿写最多','仿出爆款的']]].map(([key,label,options])=>({label,value:s['benchmark_'+key]||(key==='time'?'近 30 天':options[0]),expanded:s.benchmarkDropdown===key,open:()=>set({benchmarkDropdown:s.benchmarkDropdown===key?null:key}),options:options.map(label=>({label,pick:()=>set({['benchmark_'+key]:label,benchmarkDropdown:null})}))})),benchmarkTopRank:ranking.slice(0,3),benchmarkRank:ranking,openBenchmarkRank:()=>set({benchmarkModal:'rank'}),isBenchmarkRank:s.benchmarkModal==='rank',rankByImitate:()=>set({rankBy:'im'}),rankByPlays:()=>set({rankBy:'plays'}),rankImitateClass:s.rankBy==='plays'?'':'on',rankPlaysClass:s.rankBy==='plays'?'on':'',isBenchmarkDetail:s.benchmarkModal==='detail',benchmarkDetail:detail,benchmarkEditingProduct:!!s.benchmarkEditProduct,editBenchmarkProduct:()=>set({benchmarkEditProduct:!s.benchmarkEditProduct}),benchmarkProductChoices:d.products.map(name=>({name,cls:raw.product===name?'on':'',pick:()=>set({benchmarks:items.map(x=>x.id===raw.id?{...x,product:name}:x),benchmarkEditProduct:false})})),benchmarkEditingText:!!s.benchmarkEditText,benchmarkReadingText:!s.benchmarkEditText,editBenchmarkText:()=>set({benchmarkEditText:!s.benchmarkEditText}),setBenchmarkText:ev=>set({benchmarks:items.map(x=>x.id===raw.id?{...x,text:ev.target.value}:x)}),copyBenchmarkText:()=>this.say('文案复制好了'),openBenchmarkOrigin:()=>this.say('会在浏览器打开原视频'),removeBenchmark:()=>{set({benchmarks:items.filter(x=>x.id!==raw.id),benchmarkModal:null});this.say('已处理');},openCollect:()=>set({benchmarkModal:'collect',collectStep:'input',collectMode:'link'}),isCollect:s.benchmarkModal==='collect',collectTitle:step==='duplicate'?'这条库里已经有了':'收进对标库',collectSubtitle:step==='duplicate'?'不用再收，已经记上你也收了。':step==='input'?'别处看到的爆款收进来，全公司都能看到、拿去仿写。同一条有人收过，就记上你也收了。':s.collectFromExtract?'从提取台收：视频不用再下，口播已经认好了。':'全公司都能看到。',collectInput:step==='input',collectBusy:step==='busy',collectResultStep:step==='result',collectDuplicate:step==='duplicate',collectIsLink:s.collectMode!=='file',collectIsFile:s.collectMode==='file',collectLinkClass:s.collectMode!=='file'?'on':'',collectFileClass:s.collectMode==='file'?'on':'',collectLinkMode:()=>set({collectMode:'link'}),collectFileMode:()=>set({collectMode:'file'}),collectLink:s.collectLink||'',setCollectLink:ev=>set({collectLink:ev.target.value}),beginCollect:begin,collectFile:begin,collectResult:{...res,img:image(res),stats:res.st?'收的时候：点赞 '+res.st.l+' · 转发 '+res.st.s+' · 收藏 '+res.st.f+' · 评论 '+res.st.c:'拖进来的视频没有点赞转发这些数'},collectHasProduct:!!res.product&&!s.collectFix,collectNeedsProduct:!res.product,collectShowProducts:!res.product||s.collectFix,changeCollectProduct:()=>set({collectFix:true}),collectProductChoices:products,collectOtherProduct:()=>{const value=prompt('产品品类');if(value)set({collectResult:{...res,product:value}});},setCollectText:ev=>set({collectResult:{...res,text:ev.target.value}}),collectWhy:s.collectWhy||'',setCollectWhy:ev=>set({collectWhy:ev.target.value}),collectDisabled:!res.product,collectSaveHint:res.product?'':'先选一下产品才能收',saveCollect:()=>{close();this.say('收好了');},saveCollectAndImitate:()=>this.imitateBenchmark('b1'),duplicate:shaped(items.find(x=>x.id==='b4')||raw),viewDuplicate:()=>this.openBenchmark('b4'),imitateDuplicate:()=>this.imitateBenchmark('b4'),collectWithoutLink:()=>{if(this.newChat){const key='x'+(s.nextX||1);set({chats:{...this.chats(),[key]:{...this.newChat(true),srcKind:'text'}},chatId:key,sheet:'chat',nextX:(s.nextX||1)+1,benchmarkModal:null});}},benchmarkLibraryTab:(s.benchmarkTab||'lib')==='lib',benchmarkOriginalHotTab:s.benchmarkTab==='hot',benchmarkLibraryClass:s.benchmarkTab==='hot'?'':'on',benchmarkOriginalClass:s.benchmarkTab==='hot'?'on':'',showBenchmarkLibrary:()=>set({benchmarkTab:'lib'}),showOriginalHot:()=>set({benchmarkTab:'hot'}),festivalReminderTitle:'立冬还有 6 天，该备片了',festivalReminderProducts:'适合：骨胶原、鱼油、护膝贴 · 对标库里有 3 条',openFestivalBenchmarks:()=>{set({dashboardPage:'hot',benchmarkTab:'lib',benchmarkFestival:'f1'});},isBenchmarkBatch:s.benchmarkModal==='batch',benchmarkBatchCount:batchRows.length,benchmarkBatchRows:batchRows.map((r,i)=>({...r,img:image(r),button:r.product?'改':'选产品',editing:s.benchmarkBatchEdit===i,edit:()=>set({benchmarkBatchEdit:s.benchmarkBatchEdit===i?null:i}),products:d.products.map(name=>({name,pick:()=>set({benchmarkBatch:batchRows.map((x,k)=>i===k?{...x,product:name}:x),benchmarkBatchEdit:null})}))})),benchmarkBatchDisabled:batchRows.some(x=>!x.product),benchmarkBatchHint:batchRows.some(x=>!x.product)?'有没认出产品的，选好才能收':'库里已经有的，会记上你也收了',openBenchmarkBatch:()=>set({benchmarkModal:'batch'}),saveBenchmarkBatch:()=>{close();this.say('全收好了');},festivalRows:rows,rematchFestivalProducts:()=>this.say('已安排重新配产品，你改过的不动'),addFestival:()=>{const name=prompt('节日名称');if(!name)return;const date=prompt('日期（如 2027-01-01）');if(!date)return;set({festivalRows:(s.festivalRows||d.festivalRows).concat({id:'custom'+Date.now(),name,date,kind:'公历',lead:7,products:[],source:'你加的',remind:true})});},...(assignData?{as:{...assignData,img:image(assignData),product:assignData.title,account:'对标 · '+assignData.plat+' · '+assignData.author,shares:(assignData.st||{}).s||'—'},hasAssign:!!s.assign}:{}),...(member?{hHint:s.hTab==='lib'?'别人家跑得好的，全公司一起收；点封面看文案和数据':s.hTab==='hot'?'本组近7天转发最多的':'最近的在上面，点接着改回到当时的对话',hBig:'86',hFig:'全公司一共收了 1,286 条，这周仿出 6 条爆款',hMetas:[{label:'我收的',n:12,go:()=>set({hTab:'lib',benchmarkScope:'我收的'})},{label:'我仿写过',n:9,go:()=>set({hTab:'mine'})},{label:'本组爆款',n:7,go:()=>set({hTab:'hot'})}],hTabs:[['asg','组长派的',(s.assigned||[]).filter(a=>!s.chats?.[a.id]?.cards?.length).length],['lib','公司对标库','1,286'],['hot','本组爆款',this.hotList().length],['mine','我的仿写',Object.values(s.chats||{}).filter(c=>c.cards?.length).length]].map(([key,label,n])=>({label,n,sel:s.hTab===key,cls:s.hTab===key?'on':'',pick:()=>set({hTab:key})})),isBenchmarkTab:s.hTab==='lib',isBenchmarkAssigned:s.hTab==='asg',openCollect:()=>set({benchmarkModal:'collect',collectStep:'input',collectMode:'link'}),benchmarkAssignedCards:items.filter(x=>(s.assigned||[]).some(a=>a.id==='benchmark:'+x.id&&!s.chats?.[a.id]?.cards?.length)).map(shaped)}:{})};
  }

  state = {
    hTab: 'lib', hover: null, scrub: 0, p: 0, sec: 0, sheet: null, pvId: null, toast: null,
    chatId: null, chats: {}, nextX: 1,
    // 组长派给我的：新的在前
    assigned: [{ id: 'benchmark:b1', when: '11/01' }, { id: 'h6', when: '10/25' }],

  };



  componentWillUnmount() { cancelAnimationFrame(this._raf); clearInterval(this._clock); clearTimeout(this._toastT); clearTimeout(this._pumpT); clearTimeout(this._chatT); clearTimeout(this._srcT); }

  say(text) {
    this.setState({ toast: text });
    clearTimeout(this._toastT);
    this._toastT = setTimeout(() => this.setState({ toast: null }), 2600);
  }

  // ===== 本组爆款（近 7 天，按转发排）=====
  hotList() {
    return [
      { id: 'h1', img: '/_blob/47d025506d7b83f3d8636035a99e933f', video: '/_blob/248941c2d83f9277d9d1edf3f2b10762', product: '诺特兰德骨胶原', account: '懂车小陆分享', person: '同事6', shares: '611', plays: '23,410', likes: '1,862', dur: '1:04', when: '10/22 发的',
        text: '人过了四十，你有没有发现，爬个楼梯都得扶着栏杆？\n以前我也不当回事，直到上个月陪我妈去体检。\n医生就说了一句：骨头这东西，是要提前养的。\n后来我给家里备的就是这个诺特兰德骨胶原，一瓶整整一百二十粒。' },
      { id: 'h2', img: '/_blob/a39656b1a46a2440c85b19080129e067', video: '/_blob/c6fef49cc258edacb55e7509fbfa43e0', product: '牛友约牛肉丸', account: '许多多解读', person: '同事2', shares: '502', plays: '19,870', likes: '1,540', dur: '0:56', when: '10/23 发的',
        text: '家里来客人，你是不是也愁做什么菜？\n我家冰箱里常备的就是这个牛友约牛肉丸，手打的。\n煮汤放几颗，一口咬下去粒粒爆汁。\n孩子当早饭，大人下火锅，都能用上。\n一袋能吃好几顿，想囤的朋友点下面小黄车。' },
      { id: 'h3', img: '/_blob/be19e77928e5ee13ef60c84b19132640', video: '/_blob/d2d59c3df0f7939ed76329d37adef932', product: '诺特兰德骨胶原', account: '安然生活号', person: '你自己', shares: '377', plays: '12,480', likes: '2,318', dur: '1:02', when: '10/24 发的',
        text: '硬骨和软骨，你知道要一起护吗？\n很多人只想着补钙，其实软骨也得顾上。\n我给爸妈备的是这个诺特兰德骨胶原，一瓶一百二十粒。\n每天两粒，一瓶能吃挺久。\n家里有长辈的，可以早点备上。' },
      { id: 'h4', img: '/_blob/ba263e6ea5dad751f0d0e17de3cedc1b', video: '/_blob/05f64f9b3470cdffb8f61bfb2fcfb491', product: '修正水飞蓟籽油葛根片', account: '青禾生活号', person: '同事4', shares: '351', plays: '15,020', likes: '980', dur: '0:59', when: '10/25 发的',
        text: '经常应酬的朋友，你第二天早上是不是特别难受？\n我老公以前也是，一喝就是半夜。\n后来我给他包里放了这个修正水飞蓟籽油葛根片，水飞蓟加葛根。\n出门带着也方便，小小一瓶。\n家里有经常应酬的，可以给他备上。' },
      { id: 'h5', img: '/_blob/385dbc835120bff79f35df97ea0f57f0', video: '/_blob/f004138d4c3690cdf896a0a4dd376dfb', product: '牛友约牛肉丸', account: '懂车小陆分享', person: '同事6', shares: '298', plays: '11,300', likes: '702', dur: '0:51', when: '10/24 发的',
        text: '早上来不及做饭的，看过来。\n锅里水一开，放几颗牛友约牛肉丸，三分钟就好。\n手打的，一口咬下去粒粒爆汁。\n孩子吃得香，大人也省事。\n一袋能吃好几顿，点下面小黄车。' },
      { id: 'h6', img: '/_blob/ad3c3e54cb40c918eb2be1955d1f285d', video: '/_blob/44dd255afe8cf485b0e87497c5dd8961', product: '诺特兰德益生菌', account: '安然好物号', person: '同事1', shares: '264', plays: '9,860', likes: '611', dur: '0:58', when: '10/23 发的',
        text: '出趟差，肠胃就跟你闹脾气，你是不是也这样？\n我以前也是，换个地方吃饭就不舒服。\n现在出门我都带着这个诺特兰德益生菌，三十七种活性菌株。\n一小袋，冲水就能喝。\n经常出差的朋友，可以备上。' },
      { id: 'h7', img: '/_blob/6a9dcc9e82380fe4ab9c014b42edd1fc', video: '/_blob/70f853946bd7ce032e43441915305d52', product: '修正Omega-3鱼油', account: '安然生活号', person: '同事5', shares: '230', plays: '8,140', likes: '455', dur: '1:10', when: '10/21 发的',
        text: '敢不敢在夏天也每天吃一颗？\n很多人一到夏天，鱼油就停了。\n我家吃的是这个修正Omega-3鱼油，每瓶三十粒，正好吃一个月。\n小粒好吞，没有腥味。\n想坚持的朋友，可以试试。' }
    ];
  }

  // 别处看到的爆款：演示用的三种来源


  hotOf(id) {
    if(String(id).startsWith('benchmark:')){const b=this.benchmarkItems().find(x=>x.id===String(id).slice(10));if(b)return {...b,id,img:'/demo/缩略图/'+b.img+'.jpg',product:b.product,account:b.author,person:'',shares:(b.st||{}).s||'',benchmark:true};}

    if (String(id).charAt(0) !== 'x') return this.hotList().find((h) => h.id === id) || {};
    const c = (this.state.chats || {})[id] || {};
    return { id, img: c.srcImg || '', video: '', product: c.srcProduct || '别处的爆款', account: '', person: '', shares: '', text: c.srcText || '', outside: true, kind: c.srcKind };
  }

  // 演示用的出稿：仿写都换成截图里认出的诺特兰德益生菌；改写按爆款本身的产品






  intro(outside) {
    return outside
      ? [{ role: 'ai', text: '先把爆款原文给我：贴链接、拖视频、拖截图、贴文字都行。\n读出来以后你看一眼，有错字直接改。' }]
      : [{ role: 'ai', text: '爆款文案已经放在左边了。\n换产品：把产品截图拖进左边，点“仿写 3 篇”。\n不换产品：直接点“改写 3 篇”。' }];
  }

  newChat(outside) {
    const c = { mode: null, product: '', shots: [], detected: '', talent: '安然', busy: false, busyText: '', cards: [], focus: 0, pick: null, input: '', fresh: null, when: '刚刚', edits: 0, msgs: this.intro(outside) };
    if (outside) Object.assign(c, { outside: true, srcKind: 'link', linkInput: '', srcImg: '', srcPlat: '', srcAuthor: '', srcTitle: '', srcText: '', srcNote: '', srcProduct: '', srcDone: false, srcBusy: false, srcLoaded: false });
    return c;
  }

  // 两条以前聊过的，放在“我的仿写”里


  chats() { return this.state.chats || {}; }

  seq() { this._seq = (this._seq || 100) + 1; return this._seq; }

  chatPatch(id, patch) {
    const all = this.chats();
    const c = all[id];
    if (!c) return;
    this.setState({ chats: Object.assign({}, all, { [id]: Object.assign({}, c, patch) }) });
  }

  // 开始写 3 篇：返回“正在写”的对话，过一会儿出 3 张卡片


  // 接着说就能改：说了“第 N 篇”就改那篇，否则改刚才点的那篇；选中了句子就只改那一句


  // 别处看到的爆款：读原文（演示：截图、视频过一会儿出字）


  // 从贴的分享文字里认链接
  findLinks(text) {
    const raw = String(text || '').match(/https?:\/\/[^\s，。、"'“”]+/g) || [];
    return raw.map((u) => {
      const key = u.replace(/^https?:\/\//, '').replace(/\/$/, '');
      const host = key.split('/')[0];
      const plat = /douyin\.com$/.test(host) ? '抖音' : /(weixin\.qq\.com|finder\.video\.qq\.com)$/.test(host) ? '视频号' : '';
      return { url: key, plat };
    });
  }

  renderVals() {
    const s = this.state;
    const e = 1 - Math.pow(1 - s.p, 4);
    const pad = (n) => String(n).padStart(2, '0');
    const clk = 14 * 3600 + 30 * 60 + 12 + s.sec;
    const clock = pad(Math.floor(clk / 3600) % 24) + ':' + pad(Math.floor(clk / 60) % 60) + ':' + pad(clk % 60);
    const chats = this.chats();
    const hotsData = this.hotList();
    const charCount = (t) => String(t || '').replace(/\s+/g, '').length;
    const hasCards = (id) => this.hasCards(id, chats);

    const openChat = (id, mode) => {
      const all = this.chats();
      const base = all[id] || this.newChat(false);
      const c2 = mode === 'rewrite' && !base.cards.length ? this.genPatch(id, base, 'rewrite') : null;
      this.setState({ chats: Object.assign({}, all, { [id]: c2 || base }), chatId: id, sheet: 'chat' });
    };
    const openOutside = () => {
      const all = this.chats();
      const id = 'x' + s.nextX;
      this.setState({ chats: Object.assign({}, all, { [id]: this.newChat(true) }), chatId: id, sheet: 'chat', nextX: s.nextX + 1 });
    };

    // ---------- 爆款页 ----------
    const pending = s.assigned.filter((a) => !hasCards(a.id));
    const firstA = pending[0] ? this.hotOf(pending[0].id) : null;
    const mineIds = Object.keys(chats).filter((id) => hasCards(id));
    const order = (w) => (w === '刚刚' ? 0 : /^今天/.test(w) ? 1 : 2);
    mineIds.sort((a, b) => (chats[b].at || 0) - (chats[a].at || 0));
    const todayCards = mineIds.filter((id) => order(chats[id].when) < 2).length * 3;
    const hcards = hotsData.map((h, k) => {
      const asg = s.assigned.find((a) => a.id === h.id);
      const tags = [];
      if (asg) tags.push({ text: '组长派的 · ' + asg.when, cls: 'ink' });
      if (hasCards(h.id)) tags.push({ text: '聊过 · 能接着改', cls: 'gink' });
      const isHover = s.hover === h.id;
      return {
        id:h.id,img: h.img, video: h.video, product: h.product, account: h.account, person: h.person, shares: h.shares, dur: h.dur,
        tagCls: k < 3 ? 'gold' : '', tags, delay: 360 + k * 80,
        still: true, playing: false, scrubPct: 0,
        enter: () => this.setState({ hover: h.id, scrub: 0 }), leave: () => this.setState({ hover: null, scrub: 0 }),
        scrubMove: (ev) => {
          const el = ev && ev.currentTarget;
          if (!el || !el.getBoundingClientRect) return;
          const rect = el.getBoundingClientRect();
          const x = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
          const vid = el.querySelector && el.querySelector('video');
          if (vid && vid.duration) { try { vid.currentTime = x * vid.duration; } catch (err) {} }
          this.setState({ scrub: Math.round(x * 100) });
        },
        open: () => this.setState({ sheet: 'hpv', pvId: h.id, hover: null }),
        imitate: () => openChat(h.id, 'imitate'), rewrite: () => openChat(h.id, 'rewrite')
      };
    });
    const mine = mineIds.map((id) => {
      const c = chats[id];
      const h = this.hotOf(id);
      const src = h.outside ? '别处的爆款' + (c.srcProduct ? '（' + c.srcProduct + '）' : '') : h.product;
      return {
        id, hasImg: !!h.img, noImg: !h.img, img: h.img,
        title: c.mode === 'imitate' ? src + ' → ' + c.product : src + ' · 改写',
        sub: (c.mode === 'imitate' ? '仿写' : '改写') + ' · ' + c.talent + ' · 3 篇' + (c.edits ? ' · 改过 ' + c.edits + ' 次' : ''),
        when: c.when, go: () => this.setState({ chatId: id, sheet: 'chat' })
      };
    });
    const hpvHot = hotsData.find((h) => h.id === s.pvId) || {};

    // ---------- 仿写对话 ----------
    const cid = s.chatId;
    const chat = cid ? chats[cid] : null;
    const chHot = cid ? this.hotOf(cid) : {};
    const srcReady = !!chat && (!chat.outside || chat.srcDone);
    const kindWord = { link: '贴的链接', video: '拖进来的视频', shots: '截图', text: '贴的文字' };
    const ch = chat ? {
      title: (chat.mode === 'rewrite' ? '改写 · ' : chat.mode === 'imitate' ? '仿写 · ' : '仿写 / 改写 · ') + (chat.product || chHot.product),
      sub: chHot.benchmark ? '对标 · '+chHot.plat+' · '+(chHot.author||'拖进来的视频') : chat.outside ? '别处的爆款 · ' + (chat.srcKind === 'link' && chat.srcAuthor ? chat.srcPlat + ' · ' + chat.srcAuthor : kindWord[chat.srcKind]) : '爆款：' + chHot.product + ' · ' + chHot.account + ' · ' + chHot.person + ' · 转发 ' + chHot.shares,
      refNText: srcReady ? charCount(chHot.text) + ' 字' : '',
      needSrc: !!chat.outside && !chat.srcDone,
      srcWays: [['link', '贴链接'], ['video', '拖视频'], ['shots', '拖截图'], ['text', '贴文字']].map(([k, label]) => ({ label, cls: chat.srcKind === k ? 'on' : '', pick: () => this.chatPatch(cid, { srcKind: k, srcLoaded: false, srcBusy: false, srcText: '', srcImg: '', srcTitle: '', srcAuthor: '' }) })),
      srcLinkBox: !!chat.outside && !chat.srcDone && !chat.srcBusy && !chat.srcLoaded && chat.srcKind === 'link',
      linkInput: chat.linkInput || '', setLinkInput: (ev) => this.chatPatch(cid, { linkInput: ev && ev.target ? ev.target.value : '' }),
      linkCls: String(chat.linkInput || '').trim() ? '' : 'off', linkGo: () => this.readSource(cid, 'link'),
      linkNote: '抖音、视频号都行，一次一条。视频不存，只拿声音去听写。抖音偶尔要你验证一下：会弹出 Chrome 窗口，过了自动接着取。',
      hasCaption: chat.srcKind === 'link' && !!chat.srcTitle, caption: chat.srcTitle || '',
      srcBusy: !!chat.srcBusy, srcBusyText: chat.srcKind === 'link' ? '正在取文案：先拿声音，再听写，1 分钟的视频大约 20 秒…' : chat.srcKind === 'video' ? '正在听写，1 分钟的视频大约 10 秒…' : '正在照截图抄…',
      srcDrop: !!chat.outside && !chat.srcDone && !chat.srcBusy && !chat.srcLoaded && chat.srcKind !== 'link',
      srcDropB: chat.srcKind === 'video' ? '把视频拖进来' : chat.srcKind === 'shots' ? '把截图拖进来' : '点这里贴文字',
      srcDropS: chat.srcKind === 'video' ? '好麦只把声音拿去听写，视频不上传' : chat.srcKind === 'shots' ? '最多 3 张，也可以 Ctrl+V' : '也可以直接 Ctrl+V',
      srcDropGo: () => this.readSource(cid, chat.srcKind),
      srcEdit: !!chat.outside && !chat.srcDone && !!chat.srcLoaded,
      srcNote: chat.srcNote, srcText: chat.srcText || '',
      setSrcText: (ev) => this.chatPatch(cid, { srcText: ev && ev.target ? ev.target.value : '' }),
      srcOkCls: String(chat.srcText || '').trim() ? '' : 'off',
      srcOk: () => {
        const cur = this.chats()[cid];
        if (!String(cur.srcText || '').trim()) { this.say('先把原文贴进来'); return; }
        const known = ['诺特兰德骨胶原', '牛友约牛肉丸', '修正水飞蓟籽油葛根片', '诺特兰德益生菌', '修正Omega-3鱼油', '诺特兰德叶黄素'].find((p) => String(cur.srcText).indexOf(p) >= 0);
        this.chatPatch(cid, { srcDone: true, srcProduct: known || cur.srcProduct || '原文里的产品', msgs: cur.msgs.concat([{ role: 'ai', text: '原文有了。\n换产品：把产品截图拖进左边，点“仿写 3 篇”。\n不换产品：直接点“改写 3 篇”。' }]) });
      },
      hasRef: srcReady, refCls: chHot.img ? '' : 'noimg', hasImg: !!chHot.img, img: chHot.img, ref: chHot.text,
      canEditSrc: !!chat.outside && chat.srcDone, srcFrom: chat.outside ? (chat.srcKind === 'link' ? chat.srcPlat + ' · ' + chat.srcAuthor + ' · 听写出来的' : chat.srcKind === 'video' ? '听写出来的' : chat.srcKind === 'shots' ? '照截图抄的' : '你贴的') : '',
      editSrc: () => this.chatPatch(cid, { srcDone: false, srcLoaded: true }),
      hasShots: chat.shots.length > 0, detected: chat.detected,
      shots: chat.shots.map((name, k) => ({ name, remove: () => this.chatPatch(cid, { shots: chat.shots.filter((_, j) => j !== k), detected: chat.shots.length > 1 ? chat.detected : '' }) })),
      addShots: () => this.chatPatch(cid, { shots: ['益生菌参数.png', '益生菌详情页.png'], detected: '诺特兰德益生菌' }),
      fixName: () => this.say('演示：点一下就能改成对的产品名，下次就记住'),
      talents: ['安然', '青禾', '懂车小陆'].map((t) => ({ label: t, cls: chat.talent === t ? 'on' : '', pick: () => this.chatPatch(cid, { talent: t }) })),
      imCls: chat.shots.length && srcReady ? '' : 'off', reCls: srcReady ? '' : 'off',
      imText: chat.cards.length && chat.mode === 'imitate' ? '重新仿写' : '仿写 3 篇', reText: chat.cards.length && chat.mode === 'rewrite' ? '重新改写' : '改写 3 篇',
      goImitate: () => { const c2 = this.genPatch(cid, this.chats()[cid], 'imitate'); if (c2) this.setState({ chats: Object.assign({}, this.chats(), { [cid]: c2 }) }); },
      goRewrite: () => { const c2 = this.genPatch(cid, this.chats()[cid], 'rewrite'); if (c2) this.setState({ chats: Object.assign({}, this.chats(), { [cid]: c2 }) }); },
      msgs: chat.msgs.map((m) => ({ cls: m.role, text: m.text, hasCards: !!m.cards })),
      hasCards: chat.cards.length > 0,
      cards: chat.cards.map((c, k) => {
        const text = c.versions[c.v];
        return {
          n: c.n, label: c.label, chars: charCount(text), head: chat.talent + ' · 脚本一：' + chat.product,
          cls: (chat.focus === k ? 'focus' : '') + (chat.fresh === k ? ' fresh' : ''),
          sents: text.split('\n').map((line, j) => {
            const on = !!chat.pick && chat.pick.card === k && chat.pick.sent === j;
            return { text: line, cls: on ? 'on' : '', pick: () => this.chatPatch(cid, { pick: on ? null : { card: k, sent: j }, focus: k }) };
          }),
          hasOld: c.v > 0, ver: c.v + 1,
          undo: () => this.chatPatch(cid, { cards: chat.cards.map((x, j) => (j === k ? Object.assign({}, x, { v: Math.max(0, x.v - 1) }) : x)), focus: k }),
          copy: () => this.say('第 ' + c.n + ' 篇复制好了'),
          toSubmit: () => this.say('演示：打开“提交”，文档里已经写好“' + chat.talent + ' · 脚本一：' + chat.product + '”和这篇')
        };
      }),
      busy: chat.busy, busyText: chat.busyText,
      hasPick: !!chat.pick, pickText: chat.pick ? chat.cards[chat.pick.card].versions[chat.cards[chat.pick.card].v].split('\n')[chat.pick.sent] : '',
      clearPick: () => this.chatPatch(cid, { pick: null }),
      qLabel: chat.pick ? '这一句：' : '改第 ' + (chat.focus + 1) + ' 篇：',
      chips: (chat.pick ? [['更口语一点', 'sent'], ['换个说法', 'sent']] : [['开头再狠一点', 'hook'], ['更口语一点', 'oral'], ['短一点', 'short']])
        .map(([label, kind]) => ({ label, go: () => this.reviseSay(cid, label, kind) })),
      input: chat.input, setInput: (ev) => this.chatPatch(cid, { input: ev && ev.target ? ev.target.value : '' }),
      send: () => this.reviseSay(cid, (this.chats()[cid] || {}).input),
      ph: chat.pick ? '这一句要怎么改？' : chat.cards.length ? '说说哪里要改，比如“第 2 篇开头再狠一点”' : (srcReady ? '先点左边的“仿写 3 篇”或“改写 3 篇”' : '先在左边把爆款原文给我')
    } : {};

    const hs = [70, 120, 176, 128, 226, 158, 96, 200, 140, 80, 168, 108];
    const chatBusy = !!(chat && (chat.busy || chat.srcBusy));
    const lively = chatBusy;

    return {
      themeClass: 'hb' + (this.props.theme === 'dark' ? ' theme-dark' : ''),
      stopProp: (ev) => ev.stopPropagation(),
      clock,
      navHot: 'on',
      goHot: () => this.setState({ sheet: null, hover: null }),
      toMain: () => this.say('工作台、提交、发布在“组员 · 工作台”那张原型里'),
      toExt: () => this.say('视频提取在“组员 · 视频提取台”那张原型里'),
      isBusy: chatBusy, logoCls: chatBusy ? 'busy' : '',
      busyText: chat && chat.srcBusy ? '正在取文案' : '正在写',
      bars: hs.map((h, k) => ({ h, half: h / 2, x: -165 + k * 30, z: k % 2 === 0 ? 18 : -18, d: k * 140, cls: k === 4 ? 'g' : '' })),
      rotCls: lively ? '' : 'calm',

      // 爆款页
      isHotPage: true,
      hBig: String(Math.round(hotsData.length * e)).padStart(2, '0'),
      hMetas: [
        { label: '组长派的', n: pending.length, go: () => { if (pending[0]) openChat(pending[0].id, null); else this.say('组长派的都写过了'); } },
        { label: '我的仿写', n: mineIds.length, go: () => this.setState({ hTab: 'mine' }) },
        { label: '今天写的稿', n: todayCards, go: () => this.setState({ hTab: 'mine' }) }
      ],
      hFig: chatBusy ? '正在写 3 篇' : '本组近 7 天，转发最高 ' + (hotsData[0]?.shares || 0),
      asgHead: pending.length ? pending.length + ' 条' : '',
      asgNext: firstA ? (firstA.benchmark?firstA.title:firstA.product) : (s.assigned.length ? '派给你的都写过了' : '组长还没派'),
      asgNextCls: firstA ? '' : 'small',
      asgSub: firstA ? [firstA.benchmark?'对标':'本组爆款',firstA.benchmark?firstA.plat:'',firstA.account,firstA.person,'组长 '+pending[0].when+' 派的'].filter(Boolean).join(' · ') : '想写别的，挑下面本组的爆款，或者用别处看到的',
      hasAsgRows: pending.length > 1,
      asgRows: pending.slice(1).map((a) => { const h = this.hotOf(a.id); return { product: h.product, account: ['本组爆款',h.account,h.person].filter(Boolean).join(' · '), when: a.when + ' 派的', go: () => openChat(a.id, null) }; }),
      asgGoText: firstA ? '去仿写' : '看本组爆款',
      asgGo: () => { if (firstA) openChat(pending[0].id, null); else this.setState({ hTab: 'hot' }); },
      openOutside,
      hTabs: [['hot', '本组爆款', hotsData.length], ['mine', '我的仿写', mineIds.length]].map(([k, label, n]) => ({ label, n, sel: s.hTab === k, cls: s.hTab === k ? 'on' : '', pick: () => this.setState({ hTab: k, hover: null }) })),
      hHint: s.hTab === 'hot' ? '按转发从高到低 · 点封面看视频和文案' : '最近的在上面，点“接着改”回到当时的对话',
      isHotTab: s.hTab === 'hot'||s.hTab === 'asg', isMineTab: s.hTab === 'mine',
      hcards:s.hTab==='asg'?hcards.filter((h,k)=>pending.some(a=>a.id===hotsData[k].id)):hcards, mine, noMine: mine.length === 0,
      isHpv: s.sheet === 'hpv',
      hpv: { video: hpvHot.video, img: hpvHot.img, product: hpvHot.product, account: hpvHot.account, person: hpvHot.person, dur: hpvHot.dur, shares: hpvHot.shares, plays: hpvHot.plays, likes: hpvHot.likes, when: hpvHot.when, text: hpvHot.text,
        imitate: () => openChat(hpvHot.id, 'imitate'), rewrite: () => openChat(hpvHot.id, 'rewrite') },
      copyHot: () => this.say('文案复制好了'),

      chHotBenchmark:!!chHot.benchmark,benchmarkSourceProduct:chHot.product,
      // 仿写对话
      isChat: s.sheet === 'chat' && !!chat, ch,
      closeSheet: () => this.setState({ sheet: null }),
      ...this.benchmarkValues("Hot"),
      hasToast: !!s.toast, toast: s.toast
    };
  }
}
