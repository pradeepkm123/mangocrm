/**
 * The widths the PDF library uses for Helvetica and Helvetica-Bold (the Adobe core-14 font metrics: advance widths in 1/1000 of the
 * font size for the characters space to tilde and a few more, and the kerning between two of them). The PDF breaks the lines of a letterhead with
 * exactly these, so the paper on screen measures with them too and breaks the same lines. Characters outside ASCII are measured as
 * their unaccented letter (as wide in these fonts), any other as "?" (what the PDF prints for them).
 * Adobe's font metrics are free to use with their copyright notice: Copyright 1985-1997 Adobe Systems Incorporated. All Rights Reserved.
 */

/** Advance widths of the characters 32 to 126, regular and bold. */
export const WIDTH_REGULAR = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584]
export const WIDTH_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584]
/** The few characters outside ASCII that Windows-1252 has and that names and addresses use: en and em dash, curly quotes, bullet, ellipsis. */
export const WIDTH_EXTRA: Record<string, { regular: number; bold: number }> = {
  '\u2013': { regular: 556, bold: 556 },
  '\u2014': { regular: 1000, bold: 1000 },
  '\u2018': { regular: 222, bold: 278 },
  '\u2019': { regular: 222, bold: 278 },
  '\u201c': { regular: 333, bold: 500 },
  '\u201d': { regular: 333, bold: 500 },
  '\u2022': { regular: 350, bold: 350 },
  '\u2026': { regular: 1000, bold: 1000 },
}
/** Width of "?" (what any character the PDF font lacks is printed as). */
export const WIDTH_UNKNOWN = { regular: 556, bold: 611 }

/** Kerning (1/1000 em) by amount: the two characters of each pair follow one another in the string. */
const KERN_REGULAR_SRC: Record<string, string> = {
  '-180': "P,P.",
  '-160': "L’",
  '-150': "F,F.",
  '-140': "LYL”T-Y,Y-Y.YaYeYo",
  '-125': "V,V.",
  '-120': "ATPAT,T.TATaTeToTrTuTwTy",
  '-110': "LTLVYAYu",
  '-100': ",’,”.’.”AYy,y.",
  '-90': " YDY",
  '-85': "YO",
  '-80': "FAV-VAVeVoW,W.v,v.",
  '-70': "AVD,D.DVLWOYVaVu’ ",
  '-60': " ‘. OXY:Y;w,w.",
  '-57': "‘‘’’",
  '-50': " T V: ; AUAWFaKOKyOVPePoRVRYWAr,r.’d’r’s",
  '-45': "Fr",
  '-40': " WAvAwAyDADWKeKoO,O.OTPaRUTOU,U.UAV:V;VGVOW-Wab,b.o,o.” ",
  '-35': "p,p.",
  '-30': " “ACAGAOAQAuC,C.FeFoJ,J.KuLyOWRTRWWeWoWuayevexf,f.fafefohyoxoypyswxe",
  '-25': "vavevo",
  '-20': "B,B.JAJaJuOAROS,S.T:T;WOWyYiavawblbubvbyckeweykekonvyayeyo",
  '-15': "c,e,e.mynyovows,s.wazezo",
  '-10': "BUQUbbgrmunurawewo",
  '15': "rirkrlru",
  '25': "rmrn",
  '30': "r:r;rprvry",
  '40': "rt",
  '50': "f’",
  '60': "f”",
}
const KERN_BOLD_SRC: Record<string, string> = {
  '-140': "L’L”",
  '-120': " Y,’,”.’.”LYP,P.T-V,V.",
  '-110': "AYLVYA",
  '-100': " TF,F.PAY,Y.YoYu",
  '-90': "ATLTTATuVoYa",
  '-80': " V W “AVFALWT,T.TaToTrV-VAW,W.Yev,v.y,y.’ ’d” ",
  '-70': "DYOYYO",
  '-60': " ‘AWTeTwTyVaVuWAWor,r.’s",
  '-50': "AGAUOAOVOWOXRVRYUAVGVOVeY:Y;",
  '-46': "‘‘’’",
  '-45': "Wu",
  '-40': ", . : ; ACAOAQAvDADVDWKyO,O.OTPoRWT:T;TOV:V;W-Wanvw,w.’r",
  '-35': "KoWe",
  '-30': "AuAwAyBAD,D.KOKuLyPaPeU,U.myoxvoya",
  '-25': "yo",
  '-20': "FaJ,J.JAJuRORTRUWOWyaybubvbyckclfohymunyovoyr-rcrdrorqvawo’l’v",
  '-15': "Keavawdvdwdyevewexeykolwlyowpyrgrssw",
  '-10': "BUQUW:W;agblchcyddf,f.feggnuxeye",
  '10': "e,gervryze",
  '20': "Q,Q.e.rt",
  '30': "f’f”",
}

function pairs(src: Record<string, string>): Map<string, number> {
  const map = new Map<string, number>()
  for (const [amount, list] of Object.entries(src)) for (let i = 0; i < list.length; i += 2) map.set(list.slice(i, i + 2), Number(amount))
  return map
}
export const KERN_REGULAR = pairs(KERN_REGULAR_SRC)
export const KERN_BOLD = pairs(KERN_BOLD_SRC)
