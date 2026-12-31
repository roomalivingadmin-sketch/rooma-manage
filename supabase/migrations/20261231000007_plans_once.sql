-- 会员配套全部一次付清：12 个月 RM1,200、6 个月 RM780、体验 3 个月 RM250
update rooma.plans set billing = 'once' where code in ('M12', 'M6') and billing = 'monthly';
