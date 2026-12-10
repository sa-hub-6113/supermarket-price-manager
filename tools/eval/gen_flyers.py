# 精度テスト用の架空チラシ画像と正解データを生成する（実在の店舗・商品とは無関係）
import json, math, random
from PIL import Image, ImageDraw, ImageFont

random.seed(7)
F_BLACK = "/usr/share/fonts/opentype/noto/NotoSansCJK-Black.ttc"
F_BOLD = "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"
F_REG = "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"
F_SERIF = "/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc"

def font(path, size, idx=0):
    try:
        return ImageFont.truetype(path, size, index=idx)
    except Exception:
        return ImageFont.truetype(F_BOLD, size)

def incl(p, rate=8):
    return math.floor(p * (100 + rate) / 100)

# (name, qty_label, quantity, unit, 本体価格, kind, extra)
# kind: normal / per100 / yoridori / member / limit
FLYERS = {
    "A": {
        "store": "みどりマート 駅前店", "period": ("2026-12-10", "2026-12-13"), "period_label": "12月10日(木)→13日(日)",
        "colors": ((255, 230, 0), (220, 20, 30)),
        "items": [
            ("北海道産 男爵いも", "1袋", 1, "袋", 198, "normal", None),
            ("国産 白菜", "1/2カット", None, None, 98, "normal", None),
            ("長崎県産 みかん", "1.5kg箱", 1.5, "kg", 698, "normal", None),
            ("バナナ", "1房", None, None, 138, "normal", None),
            ("国産 若鶏もも肉", "100g当り", None, None, 98, "per100", None),
            ("豚バラ薄切り", "100g当り", None, None, 158, "per100", None),
            ("牛こま切れ", "100g当り", None, None, 238, "per100", None),
            ("生さけ切身", "1切", 1, "個", 128, "normal", None),
            ("たまご Mサイズ", "10個入", 10, "個", 178, "limit", "お一人様1パック限り"),
            ("明治 おいしい牛乳", "1000ml", 1000, "ml", 228, "normal", None),
            ("木綿豆腐", "300g", 300, "g", 58, "normal", None),
            ("納豆 3P", "3個入", 3, "個", 68, "normal", None),
            ("食パン 6枚切", "6枚切", 6, "枚", 138, "normal", None),
            ("カップ麺 各種", "1個", None, None, None, "yoridori", "よりどり3点298円"),
            ("サラダ油", "1000g", 1000, "g", 298, "member", "会員様価格278円"),
            ("ティッシュ 5箱", "5箱", 5, "個", 298, "normal10", None),
        ],
    },
    "B": {
        "store": "フレッシュあおば", "period": ("2026-12-12", "2026-12-12"), "period_label": "12/12(土) 1日限り",
        "colors": ((255, 255, 255), (0, 90, 170)),
        "items": [
            ("キャベツ", "1玉", 1, "個", 148, "normal", None),
            ("にんじん", "3本入", 3, "本", 128, "normal", None),
            ("玉ねぎ", "3個入", 3, "個", 158, "normal", None),
            ("トマト", "1パック", 1, "パック", 298, "normal", None),
            ("鶏むね肉", "100g当り", None, None, 68, "per100", None),
            ("合挽ミンチ", "100g当り", None, None, 128, "per100", None),
            ("ぶりの切身", "2切", 2, "個", 398, "normal", None),
            ("ヨーグルト 400g", "400g", 400, "g", 138, "normal", None),
            ("冷凍うどん", "5食入", 5, "袋", 198, "limit", "お一人様2点限り"),
            ("コーヒー 1.5L", "1.5L", 1.5, "L", 148, "normal", None),
            ("米 5kg", "5kg", 5, "kg", 2480, "normal", None),
            ("洗濯洗剤 詰替", "1袋", 1, "袋", 248, "normal10", None),
        ],
    },
}

def truth_of(f):
    out = []
    for name, ql, q, u, p, kind, cond in f["items"]:
        rate = 10 if kind == "normal10" else 8
        t = {"name": name, "is_sale": True}
        if kind == "per100":
            t.update(is_per_100g=True, price_excl_tax=p, price_incl_tax=incl(p, rate))
        elif kind == "yoridori":
            t.update(price_incl_tax=None, conditions=cond)
        else:
            t.update(price_excl_tax=p, price_incl_tax=incl(p, rate), quantity=q, unit=u)
            if cond:
                t["conditions"] = cond
        out.append(t)
    return {"store_name": f["store"], "period_start": f["period"][0], "period_end": f["period"][1], "items": out}

def draw_flyer(f, path, W=1600, cols=4):
    bg, accent = f["colors"]
    items = f["items"]
    rows = math.ceil(len(items) / cols)
    cell_h = 400
    H = 300 + rows * cell_h + 60
    im = Image.new("RGB", (W, H), bg)
    d = ImageDraw.Draw(im)
    d.rectangle([0, 0, W, 270], fill=accent)
    d.text((40, 20), f["store"], font=font(F_BLACK, 70), fill="white")
    d.text((40, 120), "冬の大売出し", font=font(F_SERIF, 90), fill=(255, 240, 120))
    d.text((W - 40, 200), f["period_label"], font=font(F_BOLD, 52), fill="white", anchor="rs")
    cw = (W - 40) // cols
    for i, (name, ql, q, u, p, kind, cond) in enumerate(items):
        r, c = divmod(i, cols)
        x0, y0 = 20 + c * cw, 300 + r * cell_h
        d.rounded_rectangle([x0 + 8, y0 + 8, x0 + cw - 8, y0 + cell_h - 8], 18, fill="white", outline=accent, width=4)
        # 商品写真の代わりの色ブロック
        hue = [(240, 180, 160), (180, 220, 170), (250, 220, 150), (200, 200, 240)][i % 4]
        d.ellipse([x0 + cw - 150, y0 + 30, x0 + cw - 30, y0 + 150], fill=hue)
        d.text((x0 + 24, y0 + 24), name, font=font(F_BOLD, 34 if len(name) < 9 else 28), fill=(30, 30, 30))
        d.text((x0 + 24, y0 + 78), ql, font=font(F_REG, 28), fill=(80, 80, 80))
        rate = 10 if kind == "normal10" else 8
        if kind == "yoridori":
            d.text((x0 + 24, y0 + 170), "よりどり", font=font(F_BOLD, 40), fill=accent)
            d.text((x0 + 24, y0 + 220), "3点298円", font=font(F_BLACK, 64), fill=(220, 20, 30))
        else:
            if kind == "per100":
                d.text((x0 + 24, y0 + 150), "100g当り 本体", font=font(F_REG, 26), fill=(60, 60, 60))
            else:
                d.text((x0 + 24, y0 + 150), "本体価格", font=font(F_REG, 26), fill=(60, 60, 60))
            big = font(F_BLACK, 110 if p < 1000 else 92)
            d.text((x0 + 20, y0 + 180), f"{p:,}", font=big, fill=(220, 20, 30))
            bw = d.textlength(f"{p:,}", font=big)
            d.text((x0 + 26 + bw, y0 + 250), "円", font=font(F_BOLD, 40), fill=(220, 20, 30))
            d.text((x0 + 24, y0 + 310), f"税込{incl(p, rate):,}円", font=font(F_REG, 26), fill=(60, 60, 60))
            if cond:
                d.text((x0 + 24, y0 + 345), cond, font=font(F_BOLD, 24), fill=accent)
    d.text((W // 2, H - 30), "※写真はイメージです。表示価格は本体価格です。", font=font(F_REG, 24), fill=(40, 40, 40), anchor="ms")
    im.save(path, quality=88)
    return im

for key, f in FLYERS.items():
    im = draw_flyer(f, f"tools/eval/images/{key}_full.jpg")
    w, h = im.size
    im.crop((0, 0, w, h // 2 + 60)).save(f"tools/eval/images/{key}_top.jpg", quality=88)
    im.resize((w * 600 // w, h * 600 // w)).save(f"tools/eval/images/{key}_small600.jpg", quality=80)
    json.dump(truth_of(f), open(f"tools/eval/truth/{key}_truth.json", "w"), ensure_ascii=False, indent=1)
    print(key, im.size, len(f["items"]))
