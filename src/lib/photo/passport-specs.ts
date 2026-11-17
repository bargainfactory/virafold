/**
 * Passport & visa photo rules, one entry per document, plus the crop maths
 * that turns face geometry into a compliant frame.
 *
 * Pure TypeScript with no DOM or Node imports, so the browser tool, the API
 * route and the static SEO pages all read the same numbers.
 *
 * Every entry keeps its sources and how sure we are. Where official pages
 * disagreed we took the one with the official source and wrote the conflict
 * into `otherRules`. Where an office takes the photo itself or forbids any
 * edit, `acceptance` says so and the page tells the customer before they pay.
 *
 * Rules last checked: November 2026.
 */

export type Range = readonly [number, number];
export type DocKind = "passport" | "visa" | "e-visa";

/**
 * accepted   — a home-made photo is accepted when it meets the rules.
 * check      — rules differ between offices, or were only partly published.
 * restricted — the office usually takes the photo itself, or forbids edits;
 *              useful only in the cases `acceptanceNote` describes.
 */
export type Acceptance = "accepted" | "check" | "restricted";

export interface PassportSpec {
  key: string;
  country: string;
  document: DocKind;
  /** ISO 3166-1 alpha-2 codes whose residents most likely want this one. */
  regions: string[];
  /** Printed photo size. null = digital-only document. */
  print: { widthMm: number; heightMm: number } | null;
  /** Chin to crown (or hairline, see headMeasure) on the print, in mm. */
  headHeightMm: Range | null;
  /** Chin to crown as % of photo height. */
  headHeightPct: Range | null;
  /** Override for the digital file when its framing differs from the print. */
  digitalHeadPct?: Range;
  /** True when no head size is published and we use the ICAO-style range. */
  headAssumed?: boolean;
  /** What the head height is measured to. Most offices: the crown. */
  headMeasure: "crown" | "hairline";
  eyeLineFromBottomMm: Range | null;
  eyeLineFromBottomPct: Range | null;
  /** Space between the top of the photo and the crown, mm (Japan). */
  topMarginMm?: Range;
  digital: {
    widthPx: number;
    heightPx: number;
    minKb?: number;
    maxKb?: number;
    /** True when the office publishes this pixel size; false = our safe choice. */
    official: boolean;
    /** Smallest size the office accepts, when below widthPx x heightPx. We
     *  only go down to it if the file can't otherwise meet maxKb. */
    minWidthPx?: number;
    minHeightPx?: number;
  } | null;
  digitalRule: string;
  background: string;
  backgroundHex: string;
  expression: string;
  /** A natural, closed-mouth smile is allowed (US passport only). */
  smileOk: boolean;
  glasses: string;
  /** Glasses may be worn when the rules are met. false = take them off. */
  glassesAllowed: boolean;
  headCovering: string;
  otherRules: string;
  /** Maximum photo age, in the office's words. */
  maxAge: string;
  /** "no-edits": the office forbids background or exposure changes. */
  editPolicy: "standard" | "no-edits";
  /**
   * The rules say the photo must not be digitally altered (but a photo made
   * at home is fine). "Keep my background" is pre-selected, and with it we
   * only crop and size: no background change, no brightness fix.
   */
  preferKeepBackground?: boolean;
  acceptance: Acceptance;
  acceptanceNote: string;
  /** false: we explain the rules but do not sell a photo for this one. */
  sellable: boolean;
  confidence: "high" | "medium" | "low";
  confidenceNote: string;
  officialUrl: string;
  sources: string[];
}

const ICAO_HEAD: Range = [70, 80];

export const PASSPORT_SPECS: PassportSpec[] = [
  {
    key: "us-passport",
    country: "United States",
    document: "passport",
    regions: ["US"],
    print: { widthMm: 51, heightMm: 51 },
    headHeightMm: [25, 35],
    headHeightPct: [50, 69],
    headMeasure: "crown",
    eyeLineFromBottomMm: [28, 35],
    eyeLineFromBottomPct: [56, 69],
    digital: { widthPx: 600, heightPx: 600, minKb: 54, maxKb: 10240, official: false },
    digitalRule:
      "Print: 2 x 2 in (51 x 51 mm). Online renewal accepts JPG, JPEG, PNG, HEIC or HEIF from 54 KB to 10 MB. No pixel size is published for renewals; 600 x 600 px is the square the State Department uses for its other digital photos, so it is the safe choice.",
    background: "Plain white or off-white, with no shadows, texture or lines",
    backgroundHex: "#FFFFFF",
    expression: "Neutral expression or a natural smile, both eyes open, facing the camera",
    smileOk: true,
    glasses: "Not allowed since 1 November 2016, except rare medical cases with a signed statement from a medical professional",
    glassesAllowed: false,
    headCovering:
      "Not allowed unless religious (signed statement that it is religious attire worn daily in public) or medical (doctor's statement). Full face visible, no shadows.",
    otherRules:
      "Colour photo taken within the last 6 months, head centred, no filters. Photos created or edited with AI are not accepted. Eye height 1 1/8 to 1 3/8 in (28-35 mm) from the bottom, per the State Department composition template.",
    maxAge: "6 months",
    editPolicy: "standard",
    preferKeepBackground: true,
    acceptance: "accepted",
    acceptanceNote:
      "Home photos are accepted when they meet the rules. The State Department refuses digitally altered, filtered or AI-edited photos. We only crop, resize and, if you ask, replace the background with plain white and gently fix the brightness; your face is never retouched or generated. Because a background change is an edit, 'Keep my background' is pre-selected for this document: take the photo against a plain white wall and we only crop and size it.",
    sellable: true,
    confidence: "high",
    confidenceNote:
      "High for size, head height, eye line, background and glasses: consistent across State Department pages. Medium for the digital pixel size, which is not published for renewals.",
    officialUrl: "https://travel.state.gov/content/travel/en/passports/how-apply/photos.html",
    sources: [
      "https://travel.state.gov/content/travel/en/passports/how-apply/photos.html",
      "https://travel.state.gov/en/passports/renew-replace/online/upload-digital-photo.html",
      "https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/photos/photo-composition-template.html",
      "https://travel.state.gov/content/dam/visas/policy_updates/16-STATE-106142.pdf",
    ],
  },
  {
    key: "us-visa",
    country: "United States",
    document: "visa",
    regions: [],
    print: { widthMm: 51, heightMm: 51 },
    headHeightMm: [25, 35],
    headHeightPct: [50, 69],
    headMeasure: "crown",
    eyeLineFromBottomMm: [28, 35],
    eyeLineFromBottomPct: [56, 69],
    digital: { widthPx: 600, heightPx: 600, maxKb: 240, official: true },
    digitalRule:
      "DS-160 and Diversity Visa: JPEG only, square, at least 600 x 600 px and at most 1200 x 1200 px, 240 KB or smaller, colour (sRGB). Head 50-69% of image height (chin to top of hair), eyes 56-69% of the height from the bottom.",
    background: "Plain white or off-white",
    backgroundHex: "#FFFFFF",
    expression: "Neutral, both eyes open, facing the camera directly",
    smileOk: false,
    glasses: "Not allowed (since November 2016); medical exceptions only with a signed medical statement",
    glassesAllowed: false,
    headCovering: "Only religious or medical coverings worn daily; full face visible, no shadows on the face",
    otherRules:
      "Taken within the last 6 months. No scanned photos with visible printer dots. If a printed photo is asked for at the interview, it uses the same 2 x 2 in layout as the passport photo.",
    maxAge: "6 months",
    editPolicy: "standard",
    preferKeepBackground: true,
    acceptance: "accepted",
    acceptanceNote: "Home photos are accepted when they meet the rules. The digital file is made to the DS-160 limits: 600 x 600 px, under 240 KB.",
    sellable: true,
    confidence: "high",
    confidenceNote: "High: an archived State Department page and current State Department pages agree on the pixel, file-size and head rules.",
    officialUrl: "https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/photos.html",
    sources: [
      "https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/photos.html",
      "https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/photos/digital-image-requirements.html",
      "https://webarchive.library.unt.edu/web/20120915175132/http://travel.state.gov/visa/visaphotoreq/digitalimagereq/digitalimagereq_5327.html",
    ],
  },
  {
    key: "uk-passport",
    country: "United Kingdom",
    document: "passport",
    regions: ["GB"],
    print: { widthMm: 35, heightMm: 45 },
    headHeightMm: [29, 34],
    headHeightPct: null,
    // The online service wants an uncropped head-and-shoulders photo and
    // crops it itself, so the digital file is framed wide on purpose.
    digitalHeadPct: [40, 50],
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: { widthPx: 900, heightPx: 1125, minKb: 50, maxKb: 10240, official: false, minWidthPx: 600, minHeightPx: 750 },
    digitalRule:
      "Online: at least 600 px wide and 750 px tall, 50 KB to 10 MB, colour, not altered. It must show your head, shoulders and upper body and must not be tightly cropped, because the Passport Office crops it. We make a wide 900 x 1125 px head-and-shoulders file for this.",
    background: "Plain cream or light grey, with clear contrast to your face and hair",
    backgroundHex: "#E6E6E4",
    expression: "Plain expression, mouth closed, eyes open and visible, looking straight at the camera",
    smileOk: false,
    glasses: "Avoid unless you need them. No sunglasses or tinted lenses; frames, glare, reflection or shadow must not cover the eyes.",
    glassesAllowed: true,
    headCovering: "Not allowed unless for religious or medical reasons",
    otherRules:
      "Taken within the last month; a new photo is needed for each passport. Printed photos: 45 mm high by 35 mm wide, colour, printed to a professional standard on plain white photo paper with no border, two identical photos kept loose. No shadows, no red-eye, no other people or objects. Children under 6 need not look at the camera or have a plain expression; babies under 1 need not have their eyes open.",
    maxAge: "1 month",
    editPolicy: "standard",
    preferKeepBackground: true,
    acceptance: "accepted",
    acceptanceNote: "Home photos are accepted for online applications. Remember the UK wants a photo taken within the last month.",
    sellable: true,
    confidence: "high",
    confidenceNote: "High: both gov.uk pages were read directly.",
    officialUrl: "https://www.gov.uk/photos-for-passports",
    sources: ["https://www.gov.uk/photos-for-passports", "https://www.gov.uk/photos-for-passports/photo-requirements"],
  },
  {
    key: "canada-passport",
    country: "Canada",
    document: "passport",
    regions: ["CA"],
    print: { widthMm: 50, heightMm: 70 },
    headHeightMm: [31, 36],
    headHeightPct: null,
    digitalHeadPct: [45, 50],
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: { widthPx: 1200, heightPx: 1800, minKb: 200, maxKb: 5120, official: true },
    digitalRule:
      "Online renewal only: JPEG straight from the camera, 2:3 portrait, at least 1200 x 1800 px and at most 3000 x 4500 px, 200 KB to 5 MB. Head 45-50% of the photo height in the digital file; the printed photo uses 31-36 mm.",
    background: "Plain white or light-coloured, with clear contrast with the face",
    backgroundHex: "#FFFFFF",
    expression: "Neutral, eyes open, mouth closed, not smiling or frowning",
    smileOk: false,
    glasses: "Allowed if the eyes are clearly visible with no glare. No sunglasses or tinted lenses, including tinted prescription lenses.",
    glassesAllowed: true,
    headCovering: "Only if worn daily for religious or medical reasons; full face visible, no shadows",
    otherRules:
      "2 identical photos taken by a commercial photographer, at most 6 months old. No alterations of any kind: no software changes, filters, AI, colour or brightness changes, cropping or background changes. The photographer stamps or writes the date and the studio name and address on the back of one photo, and the guarantor signs it (not needed for adult renewals).",
    maxAge: "6 months",
    editPolicy: "no-edits",
    acceptance: "restricted",
    acceptanceNote:
      "Canada requires passport photos to be taken by a commercial photographer and forbids any software change, including cropping. A photo made at home will be refused, so we don't sell one for this document. Use a photo studio, and use this page to check what they give you.",
    sellable: false,
    confidence: "high",
    confidenceNote: "High: the official canada.ca page was read directly.",
    officialUrl: "https://www.canada.ca/en/immigration-refugees-citizenship/services/canadian-passports/photos.html",
    sources: ["https://www.canada.ca/en/immigration-refugees-citizenship/services/canadian-passports/photos.html"],
  },
  {
    key: "canada-visa",
    country: "Canada",
    document: "visa",
    regions: [],
    print: { widthMm: 35, heightMm: 45 },
    headHeightMm: [31, 36],
    headHeightPct: null,
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: null,
    digitalRule:
      "The visitor visa (TRV) page sets a printed frame of at least 35 x 45 mm and gives no pixel or file-size rule. Online IRCC applications usually take a scan or digital copy of the printed photo. (IEC work permits: at least 420 x 540 px, about 240 KB, at least 60 KB.)",
    background: "Plain white or light-coloured",
    backgroundHex: "#FFFFFF",
    expression: "Neutral, mouth closed, neither frowning nor smiling, face square to the camera",
    smileOk: false,
    glasses: "Non-tinted prescription glasses are fine if both eyes are clearly visible and the frames don't cover them. No sunglasses.",
    glassesAllowed: true,
    headCovering: "Allowed for religious reasons if your full face is not covered",
    otherRules:
      "Two identical photos taken within the last 6 months, colour or black and white, on quality photo paper, full front view including the top of the shoulders. The crown is the top of the head, or where it would be if hidden by hair or a head covering.",
    maxAge: "6 months",
    editPolicy: "standard",
    acceptance: "check",
    acceptanceNote:
      "The printed size is official. IRCC doesn't publish a digital file size for visitor visas, and some visa offices ask for a photographer's details on the back, so check your instruction guide before you buy.",
    sellable: true,
    confidence: "medium",
    confidenceNote: "High for the print size (official page read). Low for the digital file, which the page doesn't describe.",
    officialUrl:
      "https://www.canada.ca/en/immigration-refugees-citizenship/services/application/application-forms-guides/temporary-resident-visa-application-photograph-specifications.html",
    sources: [
      "https://www.canada.ca/en/immigration-refugees-citizenship/services/application/application-forms-guides/temporary-resident-visa-application-photograph-specifications.html",
      "https://www.canada.ca/en/immigration-refugees-citizenship/services/work-canada/iec/apply-work-permit.html",
    ],
  },
  {
    key: "canada-pr",
    country: "Canada",
    document: "visa",
    regions: [],
    print: { widthMm: 50, heightMm: 70 },
    headHeightMm: [31, 36],
    headHeightPct: null,
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: { widthPx: 715, heightPx: 1000, maxKb: 4096, official: true },
    digitalRule: "PR card and PR online: JPEG, at least 715 x 1000 px and at most 2000 x 2800 px, up to 4 MB. Guide 5527 also accepts PNG.",
    background: "Plain, untextured white",
    backgroundHex: "#FFFFFF",
    expression: "Neutral, mouth closed, eyes open, looking at the camera",
    smileOk: false,
    glasses: "Eyes clearly visible, no glare. No sunglasses or tinted prescription lenses.",
    glassesAllowed: true,
    headCovering: "Religious or medical, worn daily; face, ears and shoulders visible",
    otherRules:
      "Taken no more than 12 months before you apply. Printed photos must be printed professionally (home prints are refused): 2 identical photos with your name, date of birth, the studio name and address and the date taken on the back (no stick-on labels).",
    maxAge: "12 months",
    editPolicy: "standard",
    acceptance: "restricted",
    acceptanceNote:
      "Use the digital file for the online PR portal. Printed PR photos must come from a photo studio with its name and address on the back, so our print sheet is not suitable for a paper PR card application.",
    sellable: true,
    confidence: "high",
    confidenceNote: "High: the official page was read directly.",
    officialUrl: "https://www.canada.ca/en/immigration-refugees-citizenship/services/permanent-residents/card/photos.html",
    sources: [
      "https://www.canada.ca/en/immigration-refugees-citizenship/services/permanent-residents/card/photos.html",
      "https://www.canada.ca/en/immigration-refugees-citizenship/services/application/application-forms-guides/guide-5527-application-permanent-residence-temporary-resident-permit-holder.html",
    ],
  },
  {
    key: "ireland-passport",
    country: "Ireland",
    document: "passport",
    regions: ["IE"],
    print: { widthMm: 35, heightMm: 45 },
    headHeightMm: null,
    headHeightPct: [70, 80],
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: { widthPx: 715, heightPx: 951, maxKb: 9216, official: true },
    digitalRule:
      "Online: at least 715 px wide by 951 px high, colour JPEG, no compression artefacts, no digital enhancement or alteration, not a scan. Maximum file size 9 MB.",
    background: "Plain light grey, white or cream with enough contrast; no objects visible",
    backgroundHex: "#EEEEEE",
    expression: "Neutral, mouth closed, not smiling, looking straight at the camera, head level",
    smileOk: false,
    glasses: "Clear glasses are fine if the frames don't cover the eyes and there's no glare or shadow on the lenses. No sunglasses.",
    glassesAllowed: true,
    headCovering: "Religious or medical only, with your full face clearly visible",
    otherRules:
      "Printed photos at least 35 x 45 mm and at most 38 x 50 mm, face 70-80% of the frame, on photo paper with a white unglazed back. Four identical photos for paper applications, no more than 6 months old.",
    maxAge: "6 months",
    editPolicy: "standard",
    preferKeepBackground: true,
    acceptance: "check",
    acceptanceNote:
      "The Irish online service accepts photos taken at home. It forbids digital enhancement, so keep your own background if your wall is plain and light.",
    sellable: true,
    confidence: "medium",
    confidenceNote: "Medium: the official pages blocked direct reading, so figures come from summaries of those pages. The 9 MB limit is less certain.",
    officialUrl: "https://www.ireland.ie/en/dfa/passports/photo-guidelines/",
    sources: ["https://www.ireland.ie/en/dfa/passports/photo-guidelines/", "https://www.dfat.gov.ie/passportonline/onlinephotoguidelines/"],
  },
  {
    key: "schengen-visa",
    country: "Schengen area",
    document: "visa",
    regions: [],
    print: { widthMm: 35, heightMm: 45 },
    headHeightMm: [32, 36],
    headHeightPct: [70, 80],
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: null,
    digitalRule: "No digital file rule: Schengen visa photos are printed, and many consulates take your photo at the visa centre anyway.",
    background:
      "Single light colour, contrasting with face and hair. German missions say neutral grey is ideal; some missions (for example Dublin and London) ask for white or off-white.",
    backgroundHex: "#EBEBEB",
    expression: "Neutral, mouth closed, looking into the camera, no smiling",
    smileOk: false,
    glasses: "Only untinted glasses with no reflections and frames clear of the eyes. No sunglasses.",
    glassesAllowed: true,
    headCovering: "Religious only; face from chin to forehead and both edges visible",
    otherRules:
      "The EU Visa Code requires an ICAO 9303 photo. Most consulates: 35 x 45 mm, face 70-80% of the photo height (32-36 mm). France-Visas allows a width of 35-40 mm. Maximum photo age depends on the mission: 6 months (Dublin) or 3 months (London).",
    maxAge: "3 to 6 months, depending on the consulate",
    editPolicy: "standard",
    acceptance: "check",
    acceptanceNote:
      "The size is the same across Schengen consulates, but the background colour and photo age differ. Check your consulate's page; many take the photo at the visa centre.",
    sellable: true,
    confidence: "medium",
    confidenceNote: "Medium: rules vary by consulate. The size and head height are consistent across German missions.",
    officialUrl: "https://uk.diplo.de/uk-en/02/visa/visa-faq-2442852",
    sources: [
      "https://dublin.diplo.de/ie-en/schengen-visa-aplications-faqs-2565772",
      "https://uk.diplo.de/uk-en/02/visa/visa-faq-2442852",
      "https://polen.diplo.de/resource/blob/487918/58f8976829936d761e5fea25f43acdc5/visa-foto-eng-data.pdf",
      "https://france-visas.gouv.fr/en-US/web/france-visas/faq",
      "https://hongkong.diplo.de/resource/blob/2572988/11fbf86d05a1668f0488a650e7d50aa6/biometric-passport-photos-d-e-data.pdf",
    ],
  },
  {
    key: "germany-passport",
    country: "Germany",
    document: "passport",
    regions: ["DE"],
    print: { widthMm: 35, heightMm: 45 },
    headHeightMm: [32, 36],
    headHeightPct: [70, 80],
    headMeasure: "hairline",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: null,
    digitalRule:
      "Since 1 May 2025, photos for German ID cards and passports applied for inside Germany are taken at the authority or sent digitally by a photographer through a secure cloud. Paper photos and uploads from consumers are not accepted there. Missions abroad still take printed 35 x 45 mm photos.",
    background: "Single light colour, contrasting with face and hair, ideally neutral grey; no shadows, no pattern",
    backgroundHex: "#E0E0E0",
    expression: "Neutral, mouth closed, no smiling, looking straight into the camera, head straight",
    smileOk: false,
    glasses: "Allowed if the lenses are untinted and non-reflective and the frames don't cover the eyes. No sunglasses.",
    glassesAllowed: true,
    headCovering: "Not allowed except for religious reasons, with the face fully visible",
    otherRules:
      "Face height 32-36 mm measured from chin to hairline for adults and children from age 10. Children under 10 get some leeway. Nose on the centre line, eyes inside the eye zone of the official template. Even lighting, no red-eye.",
    maxAge: "Recent, showing your current appearance",
    editPolicy: "standard",
    acceptance: "restricted",
    acceptanceNote:
      "Inside Germany, the passport office or a registered photographer takes your photo; a printed or downloaded photo is no longer accepted there. This photo is for applications at a German embassy or consulate abroad, which still accept printed photos.",
    sellable: true,
    confidence: "high",
    confidenceNote: "High for the size, face height, background and glasses: an official consulate PDF was read and BMI documents agree.",
    officialUrl: "https://www.personalausweisportal.de/SharedDocs/faqs/Webs/PA/DE/Haeufige-Fragen/2_biometrie_faq/C2_3_Passbild_beachten.html",
    sources: [
      "https://hongkong.diplo.de/resource/blob/2572988/11fbf86d05a1668f0488a650e7d50aa6/biometric-passport-photos-d-e-data.pdf",
      "https://www.bmi.bund.de/SharedDocs/downloads/DE/publikationen/themen/moderne-verwaltung/BMI24037-fotomustertafel.pdf",
      "https://www.personalausweisportal.de/SharedDocs/faqs/Webs/PA/DE/Haeufige-Fragen/2_biometrie_faq/C2_3_Passbild_beachten.html",
    ],
  },
  {
    key: "australia-passport",
    country: "Australia",
    document: "passport",
    regions: ["AU"],
    print: { widthMm: 35, heightMm: 45 },
    headHeightMm: [32, 36],
    headHeightPct: null,
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: null,
    digitalRule: "Australian passport photos are printed. No digital file rule is published.",
    background: "Plain white or light grey, contrasting with the face, no shadows",
    backgroundHex: "#FFFFFF",
    expression: "Neutral, mouth closed, eyes open; forehead, eyes and eyebrows fully visible",
    smileOk: false,
    glasses: "Not allowed unless medically required (with proof)",
    glassesAllowed: false,
    headCovering: "Religious only; face from chin to crown and both edges visible",
    otherRules:
      "Photo 35-40 mm wide and 45-50 mm high; face chin to crown 32-36 mm. Good-quality colour prints made by a photo lab (dye sublimation, not inkjet) on heavy glossy paper of at least 200 gsm. Less than 6 months old. The camera should be at least 1.2 m from you.",
    maxAge: "6 months",
    editPolicy: "standard",
    acceptance: "accepted",
    acceptanceNote:
      "Accepted when printed properly: have the 4 x 6 in sheet printed at a photo lab on glossy photo paper. Home inkjet prints are not accepted.",
    sellable: true,
    confidence: "medium",
    confidenceNote: "Medium-high: figures come from official passports.gov.au documents.",
    officialUrl: "https://www.passports.gov.au/help/passport-photos",
    sources: [
      "https://www.passports.gov.au/help/passport-photos",
      "https://www.passports.gov.au/sites/default/files/documents/2026-03/Camera%20operator%20guidelines.pdf",
      "https://www.passports.gov.au/sites/default/files/documents/2026-06/Printing%20a%20passport%20photo.pdf",
    ],
  },
  {
    key: "new-zealand-passport",
    country: "New Zealand",
    document: "passport",
    regions: ["NZ"],
    print: { widthMm: 35, heightMm: 45 },
    headHeightMm: null,
    headHeightPct: [62, 72],
    headAssumed: true,
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: { widthPx: 900, heightPx: 1200, minKb: 250, maxKb: 5120, official: true },
    digitalRule:
      "Online (the main route): colour, 3:4 portrait, JPG, 250 KB to 5 MB, 900-4500 px wide and 1200-6000 px high, less than 6 months old. Head including hair at most 80% of the photo height, with a clear gap above and at the sides, and shoulders and upper chest visible.",
    background: "Plain and light but NOT white, strong contrast, no shadows; pale grey works well",
    backgroundHex: "#DCDCDC",
    expression: "Neutral, mouth closed, eyes open, facing the camera straight on",
    smileOk: false,
    glasses: "Allowed only if the eyes are clearly visible with no reflection. No heavy frames, tinted lenses or sunglasses.",
    glassesAllowed: true,
    headCovering: "Religious or medical only; face fully visible",
    otherRules:
      "No hair across the eyes. Paper photos are 35 x 45 mm. The only published head-size rule is a maximum of 80% of the photo height including hair; we aim for 62-72% so there's a clear gap above your head. (NZ visas and NZeTA through Immigration NZ have different rules.)",
    maxAge: "6 months",
    editPolicy: "standard",
    acceptance: "accepted",
    acceptanceNote: "Home photos are accepted online. New Zealand does not want a white background: we use pale grey.",
    sellable: true,
    confidence: "medium",
    confidenceNote: "Medium-high: the digital limits come from official pages. A minimum head size is not published.",
    officialUrl: "https://www.passports.govt.nz/passport-photos",
    sources: [
      "https://www.passports.govt.nz/passport-photos",
      "https://www.passports.govt.nz/passport-photos/how-to-take-a-passport-photo",
      "https://www.passports.govt.nz/passport-photos/check-your-photo-meets-the-technical-requirements",
      "https://www.immigration.govt.nz/assets/inz/documents/apply-for-a-visa/Taking-acceptable-visa-photos.pdf",
    ],
  },
  {
    key: "mexico-passport",
    country: "Mexico",
    document: "passport",
    regions: ["MX"],
    print: { widthMm: 35, heightMm: 45 },
    headHeightMm: [29, 34],
    headHeightPct: [70, 80],
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: null,
    digitalRule: "",
    background: "White. Backgrounds of any other colour are rejected.",
    backgroundHex: "#FFFFFF",
    expression: "Neutral, mouth closed; smiling is not accepted",
    smileOk: false,
    glasses: "Not allowed; coloured contact lenses not accepted",
    glassesAllowed: false,
    headCovering: "Head uncovered. Caps and hats only for medical or religious reasons, and the face may never be covered.",
    otherRules:
      "Colour, 4.5 cm high by 3.5 cm wide, front view, white background, taken no more than 30 days before you apply. Digital, digitised or retouched photos are NOT accepted. Face (chin to crown) 70-80% of the height; the SRE template shows 29-34 mm. Printed on photo paper. Most SRE offices and consulates take the photo during your appointment.",
    maxAge: "30 days",
    editPolicy: "no-edits",
    acceptance: "restricted",
    acceptanceNote:
      "Mexico's SRE does not accept digital or retouched photos, and its offices and consulates take your photo at the appointment. We don't sell a photo for this one.",
    sellable: false,
    confidence: "high",
    confidenceNote: "High: the official SRE criteria PDF was read directly.",
    officialUrl: "https://intranetdgsc.sre.gob.mx/images/stories/guiaconsular/capitulo2/Anexo1_%20fotos.pdf",
    sources: [
      "https://intranetdgsc.sre.gob.mx/images/stories/guiaconsular/capitulo2/Anexo1_%20fotos.pdf",
      "https://www.ordenjuridico.gob.mx/Documentos/Federal/html/wo88592.html",
    ],
  },
  {
    key: "brazil-passport",
    country: "Brazil",
    document: "passport",
    regions: ["BR"],
    print: { widthMm: 50, heightMm: 70 },
    headHeightMm: null,
    headHeightPct: [55, 70],
    headAssumed: true,
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: null,
    digitalRule: "",
    background: "White (not blue)",
    backgroundHex: "#FFFFFF",
    expression: "Neutral; smiling is not recommended; eyes open looking at the camera",
    smileOk: false,
    glasses: "No sunglasses or thick, flashy frames. Some consulates (Tokyo) say no glasses at all, so take them off.",
    glassesAllowed: false,
    headCovering: "Hats only for religious reasons and without covering the face",
    otherRules:
      "In Brazil, the Polícia Federal takes your photo at the appointment from age 3; a 5 x 7 cm colour photo on white is only required for children under 5. Consulates abroad: 5 x 7 cm (some accept 3 x 4 or 5 x 5), colour, under 6 months old, ears and eyebrows visible. No official head-size figure was found; we use 55-70% of the height.",
    maxAge: "6 months",
    editPolicy: "standard",
    acceptance: "restricted",
    acceptanceNote:
      "Inside Brazil the Polícia Federal photographs you at the appointment. This photo is useful for young children and for consulates abroad that ask for a 5 x 7 cm print; check your consulate's page first.",
    sellable: true,
    confidence: "medium",
    confidenceNote: "Medium: the Polícia Federal page was read directly; consulate details come from summaries of official pages.",
    officialUrl: "https://www.gov.br/pf/pt-br/assuntos/passaporte/documentacao/lista",
    sources: [
      "https://www.gov.br/pf/pt-br/assuntos/passaporte/documentacao/lista",
      "https://www.gov.br/mre/pt-br/consulado-toquio/servicos-consulares/passaporte/passaporte-comum",
      "https://www.gov.br/mre/pt-br/embaixada-sao-jose/consular/especificacoes-da-fotografia-para-o-pedido-de-passaporte",
    ],
  },
  {
    key: "south-africa-passport",
    country: "South Africa",
    document: "passport",
    regions: ["ZA"],
    print: { widthMm: 35, heightMm: 45 },
    headHeightMm: [29, 34],
    headHeightPct: [70, 80],
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: null,
    digitalRule: "",
    background: "Light grey or plain cream (Home Affairs specification); several missions (Ottawa, Toronto) ask for white",
    backgroundHex: "#E6E6E4",
    expression: "Neutral, mouth closed; no grinning, frowning or raised eyebrows",
    smileOk: false,
    glasses: "Allowed if the eyes are clearly shown with no flash reflection. No dark-tinted lenses or heavy frames.",
    glassesAllowed: true,
    headCovering: "Not permitted except for religious reasons; chin to top of forehead and both edges of the face clearly shown",
    otherRules:
      "Two identical colour photos, no more than one month old, 35 mm wide by 45 mm high, head-and-shoulders close-up with the face filling 70-80% of the photo; head 29-34 mm on the DHA template. Printed professionally on high-quality photo paper. Inside South Africa, Home Affairs offices take the photo live.",
    maxAge: "1 month",
    editPolicy: "standard",
    acceptance: "check",
    acceptanceNote:
      "Inside South Africa, Home Affairs takes your photo. Missions abroad accept prints, but some want white instead of grey: check your mission's page and print the sheet at a photo lab.",
    sellable: true,
    confidence: "high",
    confidenceNote: "High: the official DHA specification sheet was read. Background colour differs between DHA and some missions.",
    officialUrl: "https://www.dirco.gov.za/uk/wp-content/uploads/sites/5/2024/04/Passport_Photo_Requirements.pdf",
    sources: ["https://www.dirco.gov.za/uk/wp-content/uploads/sites/5/2024/04/Passport_Photo_Requirements.pdf", "https://dirco.gov.za/ottawa/regular-passport/"],
  },
  {
    key: "nigeria-passport",
    country: "Nigeria",
    document: "passport",
    regions: ["NG"],
    print: { widthMm: 35, heightMm: 45 },
    headHeightMm: null,
    headHeightPct: [65, 75],
    headAssumed: true,
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: { widthPx: 600, heightPx: 800, maxKb: 2000, official: true },
    digitalRule: "NIS e-passport portal: 600 x 800 px, under 2 MB, white background, ICAO-compliant.",
    background: "White",
    backgroundHex: "#FFFFFF",
    expression: "Neutral, face centred, looking at the camera",
    smileOk: false,
    glasses: "Not stated officially. ICAO rules mean no tinted or reflective glasses; take them off to be safe.",
    glassesAllowed: false,
    headCovering: "Hair must not cover the face or ears; no headphones or masks. Religious coverings are not addressed.",
    otherRules:
      "Even lighting, neither too dark nor too bright. The 35 x 45 mm print size is the usual passport size and was not confirmed on an official page. No head size is published; we use 65-75% of the height.",
    maxAge: "Recent",
    editPolicy: "standard",
    acceptance: "check",
    acceptanceNote: "The NIS portal rule is short and the print size isn't confirmed officially. Check the NIS portal or your embassy before you buy.",
    sellable: true,
    confidence: "low",
    confidenceNote: "Low-medium: the digital rule comes from a summary of the NIS page; print size and glasses are not confirmed officially.",
    officialUrl: "https://passport.immigration.gov.ng/image-compliance",
    sources: ["https://passport.immigration.gov.ng/image-compliance", "https://nigeriaembassyusa.org/passport/"],
  },
  {
    key: "kenya-passport",
    country: "Kenya",
    document: "passport",
    regions: ["KE"],
    print: { widthMm: 51, heightMm: 51 },
    headHeightMm: null,
    headHeightPct: [70, 80],
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: null,
    digitalRule:
      "Embassy (Washington): upload as a picture (.jpeg or .png), not as a document. The eCitizen immigration page states 5.5 x 5.5 cm with the face 70-80% of the frame, which differs from the embassy's 2 x 2 in.",
    background: "Plain white",
    backgroundHex: "#FFFFFF",
    expression: "Neutral; don't smile or laugh",
    smileOk: false,
    glasses: "Not allowed",
    glassesAllowed: false,
    headCovering: "No hats or caps. Religious headgear is considered case by case, with chin, nose, eyes and eyebrows uncovered.",
    otherRules:
      "Taken within the last month (embassy) or at most 6 months ago (eCitizen). Full face and both ears visible; hair must not cover the forehead or face. Remove earrings, studs, necklaces, nose rings and earphones. The biometric photo is taken at the ePassport appointment.",
    maxAge: "1 to 6 months",
    editPolicy: "standard",
    acceptance: "check",
    acceptanceNote: "Kenyan sources disagree on the size (2 x 2 in vs 5.5 x 5.5 cm). We follow the embassy's 2 x 2 in; check what your office asks for.",
    sellable: true,
    confidence: "low",
    confidenceNote: "Low-medium: official sources conflict on size.",
    officialUrl: "https://kenyaembassydc.org/epassport/",
    sources: ["https://kenyaembassydc.org/epassport/", "https://immigration.ecitizen.go.ke/index.php?id=9"],
  },
  {
    key: "ghana-passport",
    country: "Ghana",
    document: "passport",
    regions: ["GH"],
    print: { widthMm: 35, heightMm: 45 },
    headHeightMm: null,
    headHeightPct: ICAO_HEAD,
    headAssumed: true,
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: null,
    digitalRule:
      "Mission pages ask for a JPEG upload on a white background; some cite 140 x 170 px under 1 MB. No rule was found on passport.mfa.gov.gh.",
    background: "Plain white (some missions allow off-white)",
    backgroundHex: "#FFFFFF",
    expression: "Neutral, eyes open, no hair over the eyes",
    smileOk: false,
    glasses: "No glasses or dark glasses",
    glassesAllowed: false,
    headCovering: "No hats; religious headwear is generally permitted",
    otherRules: "3.5 x 4.5 cm colour prints. Full face, forehead and both ears visible. Taken within the last 6 months. The number of copies varies by mission.",
    maxAge: "6 months",
    editPolicy: "standard",
    acceptance: "check",
    acceptanceNote: "Ghanaian missions publish slightly different rules. Check your mission's page before you buy.",
    sellable: true,
    confidence: "low",
    confidenceNote: "Low-medium: only mission pages were found and they disagree with each other.",
    officialUrl: "https://london.mfa.gov.gh/passport-application-information",
    sources: [
      "https://oslo.mfa.gov.gh/passport",
      "https://toronto.mfa.gov.gh/PassportApplicationInfo.aspx",
      "https://london.mfa.gov.gh/passport-application-information",
      "https://doha.mfa.gov.gh/PassportApplicationInfo.aspx",
    ],
  },
  {
    key: "india-passport",
    country: "India",
    document: "passport",
    regions: ["IN"],
    print: { widthMm: 51, heightMm: 51 },
    headHeightMm: [25, 35],
    headHeightPct: null,
    digitalHeadPct: [80, 85],
    headMeasure: "crown",
    eyeLineFromBottomMm: [28, 35],
    eyeLineFromBottomPct: null,
    digital: { widthPx: 630, heightPx: 810, official: true },
    digitalRule:
      "Passport Seva ICAO guideline (from 1 September 2025): colour, 630 x 810 px, face 80-85% of the frame, no editing. Mission and VFS uploads cite 20-100 KB JPEG. Inside India no photo is needed: it is taken at the Passport Seva Kendra.",
    background: "Plain white or off-white, with no shadows on the face or background",
    backgroundHex: "#FFFFFF",
    expression: "Natural and neutral, mouth closed, eyes open, full face front view",
    smileOk: false,
    glasses: "Allowed if there's no glare; no tinted glasses, and frames must not cover the eyes",
    glassesAllowed: true,
    headCovering: "Not permitted except for religious reasons; chin to top of forehead and both edges of the face must show",
    otherRules:
      "The printed size depends on where you apply. Missions in the US (through VFS) use 2 x 2 in (51 x 51 mm), head 25-35 mm, eyes 28-35 mm from the bottom; that is the print we make. Other missions differ (CGI San Francisco 35 x 35 mm for passports; Warsaw 4 x 4 cm; the paper form in India 4.5 x 3.5 cm). Wear clothes that contrast with the white background.",
    maxAge: "Recent",
    editPolicy: "standard",
    acceptance: "check",
    acceptanceNote:
      "Indian missions publish different sizes. Our print is the US VFS 2 x 2 in format and the digital file follows the Passport Seva guideline. Check your mission's photo page before you buy.",
    sellable: true,
    confidence: "medium",
    confidenceNote: "Medium: Indian missions publish conflicting sizes. The San Francisco and Warsaw PDFs were read in full.",
    officialUrl: "https://www.cgisf.gov.in/content/1553603117PHOTO_GUIDELINES.pdf",
    sources: [
      "https://www.cgisf.gov.in/content/1553603117PHOTO_GUIDELINES.pdf",
      "https://www.indianembassywarsaw.gov.in/images//Photo_specification_for_passport.pdf",
      "https://portal3.passportindia.gov.in/Online/pdf/Guidelines_for_ICAO_Compliant_Photographs_for_Passport_Applications.pdf",
      "https://visa.vfsglobal.com/one-pager/india/united-states-of-america/passport-services/pdf/photo-specifiation.pdf",
      "https://www.passportindia.gov.in/AppOnlineProject/pdf/ApplicationformInstructionBooklet-V3.0.pdf",
    ],
  },
  {
    key: "india-evisa",
    country: "India",
    document: "e-visa",
    regions: [],
    print: null,
    headHeightMm: null,
    headHeightPct: [50, 69],
    headAssumed: true,
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: { widthPx: 600, heightPx: 600, minKb: 10, maxKb: 300, official: true },
    digitalRule:
      "JPEG only, square, at least 350 x 350 px and at most 1000 x 1000 px. The e-Visa page allows 10 KB to 1 MB; the older visa upload guide says at most 300 KB. We make 600 x 600 px under 300 KB to meet both.",
    background: "Plain light-coloured or white, no shadows on the face or background, no border",
    backgroundHex: "#FFFFFF",
    expression: "Full face, front view, eyes open",
    smileOk: false,
    glasses: "Not allowed (\"without spectacles\")",
    glassesAllowed: false,
    headCovering: "Not stated on the e-Visa page; religious coverings follow the general Indian rule",
    otherRules: "Centre your head in the frame and show the full head from the top of the hair to the bottom of the chin. Digital only; no print is needed.",
    maxAge: "Recent",
    editPolicy: "standard",
    acceptance: "accepted",
    acceptanceNote: "Home photos are accepted for the Indian e-Visa. This document is digital only, so you get the file without a print sheet.",
    sellable: true,
    confidence: "high",
    confidenceNote: "High: both official pages were read directly.",
    officialUrl: "https://indianvisaonline.gov.in/evisa/tvoa.html",
    sources: ["https://indianvisaonline.gov.in/evisa/tvoa.html", "https://indianvisaonline.gov.in/visa/VSS_IMAGE.pdf"],
  },
  {
    key: "china-visa",
    country: "China",
    document: "visa",
    regions: [],
    print: { widthMm: 33, heightMm: 48 },
    headHeightMm: [28, 33],
    headHeightPct: null,
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: { widthPx: 354, heightPx: 472, minKb: 40, maxKb: 120, official: true },
    digitalRule: "Online application form: JPEG only, no larger than 354 x 472 px, 40-120 KB.",
    background: "White or close to white, no border",
    backgroundHex: "#FFFFFF",
    expression: "Neutral, eyes open, lips closed, ears visible",
    smileOk: false,
    glasses: "Posts disagree (the Embassy in India says no glasses), so take them off.",
    glassesAllowed: false,
    headCovering: "Only for religious reasons, with facial features uncovered",
    otherRules:
      "Head 28-33 mm high and 15-22 mm wide, centred. Colour photo taken in the last 6 months on glossy photo paper; one printed 33 x 48 mm photo is also needed when you hand in your application.",
    maxAge: "6 months",
    editPolicy: "standard",
    acceptance: "accepted",
    acceptanceNote: "Home photos are accepted when they meet the rules. The digital file is made to the online form's 354 x 472 px, 40-120 KB limit.",
    sellable: true,
    confidence: "high",
    confidenceNote: "High for size, head size, background and digital limits (official embassy and visa centre pages). Medium for glasses.",
    officialUrl: "https://www.visaforchina.cn/MAN4_EN/qianzhengyewu/jichuzhishi/changjianwenti/552365353674608655.html",
    sources: [
      "https://nz.china-embassy.gov.cn/eng/lsfw/visa/202310/t20231023_11166015.htm",
      "https://www.visaforchina.cn/MAN4_EN/qianzhengyewu/jichuzhishi/changjianwenti/552365353674608655.html",
      "https://visaforchina.cn/SGP4_EN/qianzhengyewu/jichuzhishi/changjianwenti/550212650076868648.html",
      "https://in.china-embassy.gov.cn/eng/lsfw/qz/202505/t20250514_11622818.htm",
    ],
  },
  {
    key: "japan-passport",
    country: "Japan",
    document: "passport",
    regions: ["JP"],
    print: { widthMm: 35, heightMm: 45 },
    headHeightMm: [32, 36],
    headHeightPct: null,
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    topMarginMm: [2, 6],
    digital: null,
    digitalRule: "",
    background: "Plain and light with no pattern or shadows; white recommended",
    backgroundHex: "#FFFFFF",
    expression: "Neutral; no smile that shows teeth or strongly raises the corners of the mouth",
    smileOk: false,
    glasses: "Allowed if frames don't cover the eyes, with no reflection and no tint; taking them off is recommended",
    glassesAllowed: true,
    headCovering: "No hats; religious or medical coverings by arrangement with the passport office",
    otherRules:
      "Head chin to crown 34 mm ± 2 mm, space above the head 4 mm ± 2 mm, face centred left to right, no border. Taken within 6 months, printed on photo paper.",
    maxAge: "6 months",
    editPolicy: "standard",
    acceptance: "accepted",
    acceptanceNote: "Home photos printed on photo paper are accepted when they meet the rules.",
    sellable: true,
    confidence: "high",
    confidenceNote: "High: a prefectural passport office page was read directly and matches an embassy PDF.",
    officialUrl: "https://www.pref.miyagi.jp/site/passport/photo.html",
    sources: [
      "https://www.pref.miyagi.jp/site/passport/photo.html",
      "https://www.pref.osaka.lg.jp/passport/top/shashin.html",
      "https://www.ng.emb-japan.go.jp/files/100315650.pdf",
      "https://www.mofa.go.jp/mofaj/toko/passport/ic_photo.html",
    ],
  },
  {
    key: "japan-visa",
    country: "Japan",
    document: "visa",
    regions: [],
    print: { widthMm: 35, heightMm: 45 },
    headHeightMm: [32, 36],
    headHeightPct: [70, 80],
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: null,
    digitalRule: "eVISA digital rules are not confirmed on an official page.",
    background: "White, with no shadows",
    backgroundHex: "#FFFFFF",
    expression: "Facing forward, neutral",
    smileOk: false,
    glasses: "Not specified for visas; follow the passport rule (no tint, no glare)",
    glassesAllowed: true,
    headCovering: "No hat; ears fully visible",
    otherRules:
      "Taken within 6 months, of the applicant only. Accepted size varies by embassy: 45 x 35 mm at most posts, while the Embassy in India requires 45 x 45 mm. Common refusals: space above the head too narrow, face too big or too small.",
    maxAge: "6 months",
    editPolicy: "standard",
    acceptance: "check",
    acceptanceNote: "Most Japanese embassies use 35 x 45 mm, but some (India) want 45 x 45 mm. Check your embassy's visa page.",
    sellable: true,
    confidence: "medium",
    confidenceNote: "Medium: the VFS Singapore PDF was read; embassy pages differ.",
    officialUrl: "https://www.vfsglobal.com/one-pager/japan/singapore/english/pdf/Photo-Specifications.pdf",
    sources: [
      "https://www.vfsglobal.com/one-pager/japan/singapore/english/pdf/Photo-Specifications.pdf",
      "https://www.oman.emb-japan.go.jp/itpr_en/3visit.html",
      "https://www.be.emb-japan.go.jp/itpr_en/consular_visa.html",
      "https://www.denver.us.emb-japan.go.jp/itpr_en/visa14.html",
      "https://www.in.emb-japan.go.jp/photo.html",
    ],
  },
  {
    key: "south-korea-passport",
    country: "South Korea",
    document: "passport",
    regions: ["KR"],
    print: { widthMm: 35, heightMm: 45 },
    headHeightMm: [32, 36],
    headHeightPct: null,
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: null,
    digitalRule: "",
    background: "Plain white with no border; no other people or objects, no shadows",
    backgroundHex: "#FFFFFF",
    expression: "Neutral only, mouth closed, no smiling or frowning, eyes on the camera",
    smileOk: false,
    glasses: "Allowed with no flash reflection; no tinted glasses, sunglasses or coloured contact lenses; eyes not covered",
    glassesAllowed: true,
    headCovering: "No hat; religious headwear only if worn daily, with forehead to chin visible",
    otherRules: "Head from the top of the hair to the bottom of the chin 3.2-3.6 cm. Colour, full face from the front, taken within the last 6 months. No red-eye.",
    maxAge: "6 months",
    editPolicy: "standard",
    acceptance: "accepted",
    acceptanceNote: "Home photos printed on photo paper are accepted when they meet the rules.",
    sellable: true,
    confidence: "high",
    confidenceNote: "High: an official Korean municipal passport office page was read directly.",
    officialUrl: "https://www.guri.go.kr/eng/contents.do?key=2811",
    sources: ["https://www.guri.go.kr/eng/contents.do?key=2811"],
  },
  {
    key: "philippines-passport",
    country: "Philippines",
    document: "passport",
    regions: ["PH"],
    print: { widthMm: 35, heightMm: 45 },
    headHeightMm: null,
    headHeightPct: ICAO_HEAD,
    headAssumed: true,
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: null,
    digitalRule: "",
    background: "White",
    backgroundHex: "#FFFFFF",
    expression: "Neutral",
    smileOk: false,
    glasses: "Accessories that hide the face are removed; most guidance says take glasses off",
    glassesAllowed: false,
    headCovering: "Anything that hides the face must be removed",
    otherRules:
      "The DFA captures your photo with your biometrics at the appointment, so you normally don't bring one. Some posts abroad still ask for four 4.5 x 3.5 cm colour photos for travel documents. Wear a collared or high-necked top in a colour that contrasts with white.",
    maxAge: "Recent",
    editPolicy: "standard",
    acceptance: "restricted",
    acceptanceNote:
      "The DFA takes your passport photo at the appointment. This print is only useful at posts abroad that ask you to bring photos; check your post's page first.",
    sellable: true,
    confidence: "low",
    confidenceNote: "Low-medium: the DFA position is that the photo is taken on site. The print size comes from post pages.",
    officialUrl: "https://consular.dfa.gov.ph/passport-general-information/",
    sources: [
      "https://consular.dfa.gov.ph/passport-general-information/",
      "https://consular.dfa.gov.ph/services/passport/passport-faqs",
      "https://honolulupcg.dfa.gov.ph/consular-services/passport",
      "https://lisbonpe.dfa.gov.ph/index.php/news-and-events/public-advisories/79-consular-section",
    ],
  },
  {
    key: "pakistan-passport",
    country: "Pakistan",
    document: "passport",
    regions: ["PK"],
    print: { widthMm: 35, heightMm: 45 },
    headHeightMm: [29, 34],
    headHeightPct: null,
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: { widthPx: 350, heightPx: 467, maxKb: 20, official: true },
    digitalRule:
      "Online renewal portal: the file must not exceed 20 KB. An older DGIP page gives 350 x 467 px JPEG. We make 350 x 467 px under 20 KB to meet both.",
    background: "White",
    backgroundHex: "#FFFFFF",
    expression: "Neutral, eyes open",
    smileOk: false,
    glasses: "Not clearly stated by DGIP; take them off to be safe",
    glassesAllowed: false,
    headCovering: "Religious only, with the face fully visible",
    otherRules: "45 mm high by 35 mm wide; head and shoulders fill the frame, head 29-34 mm. No more than 6 months old. Photos cut down from larger pictures are not accepted.",
    maxAge: "6 months",
    editPolicy: "standard",
    acceptance: "check",
    acceptanceNote: "DGIP pages disagree on pixel and file-size limits. Our file meets the strictest (20 KB). The paper rules mention professionally taken photos.",
    sellable: true,
    confidence: "medium",
    confidenceNote: "Medium: figures come from summaries of official DGIP pages, which disagree on file limits.",
    officialUrl: "https://onlinemrp.dgip.gov.pk/photo-requirements",
    sources: [
      "https://onlinemrp.dgip.gov.pk/photo-requirements",
      "https://onlinemrp.dgip.gov.pk/doc-upload-guidelines",
      "https://dgip.gov.pk/eServices/online-passport.php",
      "https://dgip.gov.pk/visa/",
    ],
  },
  {
    key: "vietnam-evisa",
    country: "Vietnam",
    document: "e-visa",
    regions: [],
    print: { widthMm: 40, heightMm: 60 },
    headHeightMm: null,
    headHeightPct: [55, 70],
    headAssumed: true,
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: { widthPx: 472, heightPx: 709, maxKb: 50, official: false },
    digitalRule:
      "Portrait: a recent 4 x 6 cm image, JPG, under 2 MB (evisa.gov.vn). One immigration page says under 50 KB, so we keep the file under 50 KB. 472 x 709 px is 4 x 6 cm at 300 dpi.",
    background: "White; dark or decorated backgrounds are not accepted",
    backgroundHex: "#FFFFFF",
    expression: "Straight face, looking at the camera",
    smileOk: false,
    glasses: "Not allowed",
    glassesAllowed: false,
    headCovering: "No hat",
    otherRules: "Front-facing, both ears showing. Formal clothes. Taken within 6 months (US embassy) or 1 year (MOFA). A scan of your passport's photo page is also needed.",
    maxAge: "6 to 12 months",
    editPolicy: "standard",
    acceptance: "accepted",
    acceptanceNote: "Home photos are accepted for the Vietnam e-visa. The file is kept under 50 KB to meet the stricter portal.",
    sellable: true,
    confidence: "medium",
    confidenceNote: "Medium: official portal text was read through summaries; file limits differ between portals. No head size is published; we use 55-70%.",
    officialUrl: "https://evisa.gov.vn/instruction",
    sources: [
      "https://evisa.gov.vn/instruction",
      "https://evisa.gov.vn/e-visa/foreigners",
      "https://visa.mofa.gov.vn/NewsDetail.aspx?type=Guide&id=32",
      "https://www.xuatnhapcanh.gov.vn/khai-thi-thuc-dien-tu/cap-thi-thuc-dien-tu",
    ],
  },
  {
    key: "thailand-visa",
    country: "Thailand",
    document: "e-visa",
    regions: [],
    print: { widthMm: 35, heightMm: 45 },
    headHeightMm: null,
    headHeightPct: [70, 80],
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: { widthPx: 900, heightPx: 1200, maxKb: 3072, official: false },
    digitalRule: "Thai e-Visa: JPG, at least 300 PPI, up to 3 MB, portrait with a 3:4 width-to-height ratio. No pixel size is published; we make 900 x 1200 px.",
    background: "Plain white, no texture (some posts accept off-white)",
    backgroundHex: "#FFFFFF",
    expression: "Neutral, mouth closed",
    smileOk: false,
    glasses: "If you wear glasses there must be no flash on the eyes; most posts discourage glasses",
    glassesAllowed: false,
    headCovering: "No headgear, hat or earphones except for religious reasons",
    otherRules:
      "Head (top of hair to chin) about 70% of the photo height, or face 70-80%. Face to shoulders only, taken within the last 6 months. Photos cut from a passport or changed with face apps are refused. Paper photo size varies by post (35 x 45 mm is common).",
    maxAge: "6 months",
    editPolicy: "standard",
    acceptance: "check",
    acceptanceNote: "Thai embassies describe the e-Visa photo slightly differently. The digital file is the important one; check your embassy's page for print size.",
    sellable: true,
    confidence: "medium",
    confidenceNote: "Medium: several official embassy pages were read; no single official print size exists.",
    officialUrl: "https://singapore.thaiembassy.org/en/page/photograph-specifications-e-visa",
    sources: [
      "https://doha.thaiembassy.org/en/publicservice/e-visa-information",
      "https://singapore.thaiembassy.org/en/page/photograph-specifications-e-visa",
      "https://thaiembassy.at/en/content_page/item/1154-guide-to-visa-photo-requirements.html",
      "https://london.thaiembassy.org/en/page/visa-general-information",
    ],
  },
  {
    key: "malaysia-passport",
    country: "Malaysia",
    document: "passport",
    regions: ["MY"],
    print: { widthMm: 35, heightMm: 50 },
    headHeightMm: [25, 30],
    headHeightPct: [50, 60],
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: null,
    digitalRule: "",
    background: "White with no shadows",
    backgroundHex: "#FFFFFF",
    expression: "Look directly at the camera, eyes open, mouth closed",
    smileOk: false,
    glasses: "Glasses and contact lenses are not permitted",
    glassesAllowed: false,
    headCovering: "No hats or headwear; hair must not cover the face; a hijab must not cover the forehead (a dark hijab is recommended)",
    otherRules:
      "Adults are photographed at the passport office by live capture. A printed photo is only required for children under 4: one 35 x 50 mm photo on white, face 25-30 mm. Dark clothing covering the shoulders and chest.",
    maxAge: "Recent",
    editPolicy: "standard",
    acceptance: "restricted",
    acceptanceNote: "Adults are photographed at the passport office. This print is for children under 4, the one case where Malaysia asks you to bring a photo.",
    sellable: true,
    confidence: "high",
    confidenceNote: "High: the official Immigration Department page was read.",
    officialUrl: "https://www.imi.gov.my/index.php/en/main-services/passport/malaysian-international-passport/",
    sources: [
      "https://www.imi.gov.my/index.php/en/main-services/passport/malaysian-international-passport/",
      "https://esd.imi.gov.my/portal/photo-requirements/",
      "https://www.kln.gov.my/documents/9375064/0/PASSPORT+PHOTO+SPECIFICATION+AND+SAMPLE+MALAYSIA.pdf",
    ],
  },
  {
    key: "singapore-passport",
    country: "Singapore",
    document: "passport",
    regions: ["SG"],
    print: { widthMm: 35, heightMm: 45 },
    headHeightMm: [25, 35],
    headHeightPct: null,
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: { widthPx: 400, heightPx: 514, maxKb: 8192, official: true },
    digitalRule: "e-Services upload: exactly 400 x 514 px; JPG, JPEG, HEIC, HEIF or PNG; up to 8 MB. Resizing is allowed; no other changes or filters.",
    background: "White; if your hair or head covering is white, the background must be light grey",
    backgroundHex: "#FFFFFF",
    expression: "Full face, looking directly at the camera, head straight, eyes open",
    smileOk: false,
    glasses: "Allowed if the eyes show clearly with no flash reflection and the frame doesn't cover them; no tinted glasses or sunglasses",
    glassesAllowed: true,
    headCovering: "Not allowed unless worn by religious or racial custom, with your full face showing",
    otherRules: "Face 25-35 mm from chin to crown, no border, taken within the last 3 months, colour, even lighting, no shadows, bright spots or red-eye. Matte or semi-matte print. ICA notes that arm's-length selfies usually don't meet the rules: use the timer with the phone about 1.5 m away.",
    maxAge: "3 months",
    editPolicy: "standard",
    acceptance: "accepted",
    acceptanceNote: "Accepted when the photo meets the rules. ICA says resizing is fine but other changes are not, so keep your own background if your wall is plain white.",
    sellable: true,
    confidence: "high",
    confidenceNote: "High: both official pages were read directly.",
    officialUrl: "https://www.ica.gov.sg/photo-guidelines",
    sources: ["https://www.ica.gov.sg/photo-guidelines", "https://washington.mfa.gov.sg/consular-services/citizens-services/apply-or-renew-singapore-passport/"],
  },
  {
    key: "uae-visa",
    country: "United Arab Emirates",
    document: "visa",
    regions: [],
    print: { widthMm: 35, heightMm: 45 },
    headHeightMm: null,
    headHeightPct: [70, 80],
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: null,
    digitalRule: "No official pixel or file-size rule; upload channels (ICP, GDRFA) set their own limits.",
    background: "White",
    backgroundHex: "#FFFFFF",
    expression: "Neutral, face straight, looking directly at the camera, mouth closed",
    smileOk: false,
    glasses: "Only medical glasses, with the eyes clearly visible, no flash reflection and no tint; sunglasses prohibited",
    glassesAllowed: true,
    headCovering: "Not permitted except for religious reasons; chin to top of forehead and both edges of the face visible; no hats",
    otherRules: "No more than 6 months old. Close-up of the head and top of the shoulders, face 70-80% of the photo. 3.5 x 4.5 cm, white background, eyes open, no border.",
    maxAge: "6 months",
    editPolicy: "standard",
    acceptance: "accepted",
    acceptanceNote: "Home photos are accepted when they meet the rules. The upload portals set their own file limits.",
    sellable: true,
    confidence: "medium",
    confidenceNote: "Medium-high: the ICP manual and FAQ were read directly.",
    officialUrl: "https://icp.gov.ae/en/faq/",
    sources: [
      "https://smartservices.icp.gov.ae/echannels/web/client/manual/icao/icao_english.pdf",
      "https://icp.gov.ae/en/faq/",
      "https://icp.gov.ae/wp-content/themes/ica_v3/assets/images/servicesGuideEN2024.pdf",
    ],
  },
  {
    key: "saudi-arabia-visa",
    country: "Saudi Arabia",
    document: "e-visa",
    regions: [],
    print: { widthMm: 51, heightMm: 51 },
    headHeightMm: null,
    headHeightPct: [70, 80],
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: { widthPx: 200, heightPx: 200, minKb: 5, maxKb: 100, official: true },
    digitalRule: "Saudi eVisa: 200 x 200 px, 5-100 KB, one photo.",
    background: "White, no pattern, no shadows",
    backgroundHex: "#FFFFFF",
    expression: "Head neither angled nor turned, eyes on the camera, both ears and cheeks clearly visible",
    smileOk: false,
    glasses: "Not mentioned on the eVisa page; take them off to be safe",
    glassesAllowed: false,
    headCovering: "Generally not permitted; religious exceptions if the face is visible from the chin to the forehead",
    otherRules: "Face 70-80% of the frame, centred. No more than 6 months old. Embassy (sticker) visas use a 2 x 2 in photo on white.",
    maxAge: "6 months",
    editPolicy: "standard",
    acceptance: "accepted",
    acceptanceNote: "Home photos are accepted for the Saudi eVisa. The file is made to the 200 x 200 px, 5-100 KB rule.",
    sellable: true,
    confidence: "high",
    confidenceNote: "High for the eVisa file (official page read). Medium for the 2 x 2 in print, from older embassy pages.",
    officialUrl: "https://visa.visitsaudi.com/Home/PhotoSpecifications",
    sources: [
      "https://visa.visitsaudi.com/Home/PhotoSpecifications",
      "https://embassies.mofa.gov.sa/sites/usa/EN/CONSULARANDTRAVELSERVICES/VISAAPPLICATION/Pages/Guideline-accepted-photographs-saudi-visas.aspx",
    ],
  },
  {
    key: "turkey-passport",
    country: "Türkiye",
    document: "passport",
    regions: ["TR"],
    print: { widthMm: 50, heightMm: 60 },
    headHeightMm: [32, 36],
    headHeightPct: null,
    headMeasure: "hairline",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: null,
    digitalRule: "",
    background: "White, no pattern, no shadows",
    backgroundHex: "#FFFFFF",
    expression: "Neutral, eyes open, facing the camera",
    smileOk: false,
    glasses: "Not confirmed officially; take them off to be safe",
    glassesAllowed: false,
    headCovering: "Not confirmed officially; face and both edges from chin to hairline fully visible",
    otherRules:
      "Biometric 50 x 60 mm, newly taken. The official document gives the hairline-to-chin distance as 32-36 mm and also says the face should fill 70-80% of the image; the two figures don't agree, so we follow the 32-36 mm. Nose on the vertical centre line. Don't cut it down to 35 x 45.",
    maxAge: "Recent",
    editPolicy: "standard",
    acceptance: "check",
    acceptanceNote: "The official Turkish document has two head-size figures that don't agree. Check with your registry office (NVİ) or consulate.",
    sellable: true,
    confidence: "medium",
    confidenceNote: "Medium: a Turkish government document confirms 50 x 60 mm on white; its head measure is inconsistent.",
    officialUrl: "https://www.dhmi.gov.tr/Documents/Biometrik%20Foto%C4%9Fraf%20%C3%96zellikleri-.pdf",
    sources: [
      "https://www.dhmi.gov.tr/Documents/Biometrik%20Foto%C4%9Fraf%20%C3%96zellikleri-.pdf",
      "https://newyork-bk.mfa.gov.tr/Content/assets/consulate/images/localCache/1/e4de8dcf-3c57-42d8-adae-46d1352f1cfc.pdf",
    ],
  },
  {
    key: "russia-visa",
    country: "Russia",
    document: "visa",
    regions: [],
    print: { widthMm: 35, heightMm: 45 },
    headHeightMm: null,
    headHeightPct: [70, 80],
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: null,
    digitalRule: "Unified e-visa: JPEG with a 35:45 aspect ratio; no pixel or file-size limit stated.",
    background: "Plain light colour with no shadows; white is the safest",
    backgroundHex: "#FFFFFF",
    expression: "Full-face view, head not tilted or turned",
    smileOk: false,
    glasses: "Eyes clearly visible; no flash reflection, no tint, frames must not cover the eyes",
    glassesAllowed: true,
    headCovering: "Only where religious beliefs require; face visible from the chin to the top of the forehead",
    otherRules: "Face 70-80% of the photo, head centred showing the top of the head and the top of the shoulders. At most 6 months old, no border, nobody and nothing else in the shot.",
    maxAge: "6 months",
    editPolicy: "standard",
    acceptance: "accepted",
    acceptanceNote: "Home photos are accepted for the e-visa when they meet the rules.",
    sellable: true,
    confidence: "high",
    confidenceNote: "High for the e-visa rules (official MFA portal read). Medium for paper visas.",
    officialUrl: "https://evisa.kdmid.ru/",
    sources: [
      "https://evisa.kdmid.ru/",
      "https://pusan.mid.ru/en/visa/visa_photo_specifications/",
      "https://sanfrancisco.mid.ru/en_US/tourist-visa",
      "http://www.norway.mid.ru/en/visa_01.html",
    ],
  },
  {
    key: "israel-passport",
    country: "Israel",
    document: "passport",
    regions: ["IL"],
    print: { widthMm: 50, heightMm: 50 },
    headHeightMm: null,
    headHeightPct: [50, 69],
    headAssumed: true,
    headMeasure: "crown",
    eyeLineFromBottomMm: null,
    eyeLineFromBottomPct: null,
    digital: null,
    digitalRule: "",
    background: "White",
    backgroundHex: "#FFFFFF",
    expression: "Neutral",
    smileOk: false,
    glasses: "Not confirmed officially; take them off to be safe",
    glassesAllowed: false,
    headCovering: "Not confirmed officially",
    otherRules:
      "Biometric Israeli passports are issued only in Israel, where the clerk photographs you. Non-biometric passports and travel documents issued abroad need two identical recent colour photos, 5 x 5 cm, on white. No head size is published; we use the 2 x 2 in layout (head 50-69%).",
    maxAge: "Recent",
    editPolicy: "standard",
    acceptance: "restricted",
    acceptanceNote: "In Israel the Population Authority photographs you. This 5 x 5 cm print is for non-biometric passports and travel documents applied for abroad.",
    sellable: true,
    confidence: "low",
    confidenceNote: "Low-medium: only summaries of official pages were available.",
    officialUrl: "https://www.gov.il/en/service/issuing_and_extending_travel_documents",
    sources: [
      "https://www.gov.il/en/service/issuing_and_extending_travel_documents",
      "https://www.gov.il/en/service/application_for_biometric_passport2",
      "https://embassies.gov.il/CHICAGO/CONSULARSERVICES/Pages/Passports.aspx",
    ],
  },
];

export const PASSPORT_SPEC_KEYS: string[] = PASSPORT_SPECS.map((s) => s.key);

const BY_KEY = new Map(PASSPORT_SPECS.map((s) => [s.key, s]));

export function getSpec(key: string | null | undefined): PassportSpec | null {
  if (!key) return null;
  return BY_KEY.get(key) ?? null;
}

const DOC_LABEL: Record<DocKind, string> = { passport: "passport", visa: "visa", "e-visa": "e-visa" };

/** "United States passport", "Canada visa (PR card)", "India e-visa". */
export function specTitle(s: PassportSpec): string {
  if (s.key === "canada-pr") return "Canada permanent resident";
  if (s.key === "canada-visa") return "Canada visitor visa";
  return `${s.country} ${DOC_LABEL[s.document]}`;
}

/** Default document for a browser locale ("en-US" → us-passport). */
export function defaultSpecForLocale(locale: string | null | undefined): PassportSpec {
  const region = (locale ?? "").split(/[-_]/)[1]?.toUpperCase() ?? "";
  const matches = PASSPORT_SPECS.filter((s) => s.regions.includes(region));
  return matches.find((s) => s.sellable) ?? matches[0] ?? PASSPORT_SPECS[0];
}

// ---- Geometry ---------------------------------------------------------------

/** Print sizes written as 51 mm are 2 in (50.8 mm); keep the inch exact so
 *  three of them fit a 6 in sheet side by side. */
export function exactMm(mm: number): number {
  return mm === 51 ? 50.8 : mm;
}

export function mmToPx(mm: number, dpi: number): number {
  return Math.round((exactMm(mm) / 25.4) * dpi);
}

const mid = (r: Range) => (r[0] + r[1]) / 2;

export interface Frame {
  kind: "digital" | "print";
  widthPx: number;
  heightPx: number;
  /** Allowed head height as a fraction of the frame height (0-1). */
  head: Range;
  /** Allowed eye line, measured from the bottom, as a fraction (0-1). */
  eyeFromBottom: Range | null;
  /** Allowed space above the crown, as a fraction (0-1). */
  topMargin: Range | null;
  measure: "crown" | "hairline";
}

/** The pixel size of the digital file: the office's size, or 600 dpi of the print. */
export function digitalSize(spec: PassportSpec): { widthPx: number; heightPx: number; dpi: number | null } {
  if (spec.digital) {
    const dpi = spec.print ? Math.round(spec.digital.widthPx / (exactMm(spec.print.widthMm) / 25.4)) : null;
    return { widthPx: spec.digital.widthPx, heightPx: spec.digital.heightPx, dpi };
  }
  const p = spec.print!;
  return { widthPx: mmToPx(p.widthMm, 600), heightPx: mmToPx(p.heightMm, 600), dpi: 600 };
}

function pctRange(r: Range): Range {
  return [r[0] / 100, r[1] / 100];
}

/** The target frame for the digital file or the printed photo. */
export function frameFor(spec: PassportSpec, kind: "digital" | "print"): Frame | null {
  if (kind === "print" && !spec.print) return null;
  const size = kind === "digital" ? digitalSize(spec) : { widthPx: mmToPx(spec.print!.widthMm, 300), heightPx: mmToPx(spec.print!.heightMm, 300) };
  const printH = spec.print ? exactMm(spec.print.heightMm) : null;

  let head: Range;
  if (kind === "digital" && spec.digitalHeadPct) head = pctRange(spec.digitalHeadPct);
  else if (kind === "print" && spec.headHeightMm && printH) head = [spec.headHeightMm[0] / printH, spec.headHeightMm[1] / printH];
  else if (spec.headHeightPct) head = pctRange(spec.headHeightPct);
  else if (spec.headHeightMm && printH) head = [spec.headHeightMm[0] / printH, spec.headHeightMm[1] / printH];
  else head = pctRange(ICAO_HEAD);

  // The wide UK digital frame and other digital overrides keep no eye rule.
  const wideOverride = kind === "digital" && Boolean(spec.digitalHeadPct);
  let eyeFromBottom: Range | null = null;
  if (!wideOverride) {
    if (spec.eyeLineFromBottomPct) eyeFromBottom = pctRange(spec.eyeLineFromBottomPct);
    else if (spec.eyeLineFromBottomMm && printH) eyeFromBottom = [spec.eyeLineFromBottomMm[0] / printH, spec.eyeLineFromBottomMm[1] / printH];
  }
  const topMargin: Range | null = spec.topMarginMm && printH ? [spec.topMarginMm[0] / printH, spec.topMarginMm[1] / printH] : null;

  return { kind, widthPx: size.widthPx, heightPx: size.heightPx, head, eyeFromBottom, topMargin, measure: spec.headMeasure };
}

/** Face geometry in source pixels. */
export interface FaceGeometry {
  crownY: number;
  chinY: number;
  eyeY: number;
  centerX: number;
  /** Top of the forehead; used when the office measures to the hairline. */
  hairlineY: number;
}

export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type CropIssue = "too-close" | "no-room-top" | "no-room-bottom" | "no-room-sides" | "head-size" | "eye-line";

export interface CropResult {
  rect: CropRect;
  /** Achieved head height, eye line from the bottom and space above the crown (fractions). */
  headFrac: number;
  eyeFrac: number;
  topMarginFrac: number;
  /** Achieved positions inside the crop, as fractions from the top. */
  crownAt: number;
  chinAt: number;
  eyeAt: number;
  fits: boolean;
  issues: CropIssue[];
}

const MIN_CROWN_GAP = 0.025;

/**
 * The crop rectangle (source px) that puts the head and eyes in the middle of
 * the allowed ranges. When the photo is too tight to allow that, the crop is
 * shrunk and shifted to stay inside the photo, and `issues` says what was
 * missing so the customer can retake.
 */
export function computeCrop(g: FaceGeometry, frame: Frame, srcW: number, srcH: number): CropResult {
  const aspect = frame.widthPx / frame.heightPx;
  const topY = frame.measure === "hairline" ? g.hairlineY : g.crownY;
  const headPx = Math.max(1, g.chinY - topY);

  let h = headPx / mid(frame.head);
  let w = h * aspect;

  const placeTop = (hh: number): number => {
    const crownGap = MIN_CROWN_GAP * hh;
    if (frame.eyeFromBottom) {
      const [eLo, eHi] = frame.eyeFromBottom;
      const lo = g.eyeY - (1 - eLo) * hh; // eye line at its lowest allowed spot
      const hi = g.eyeY - (1 - eHi) * hh; // eye line at its highest allowed spot
      let t = g.eyeY - (1 - mid(frame.eyeFromBottom)) * hh;
      t = Math.min(t, g.crownY - crownGap);
      return Math.max(lo, Math.min(hi, t));
    }
    if (frame.topMargin) return g.crownY - mid(frame.topMargin) * hh;
    const free = 1 - (g.chinY - g.crownY) / hh;
    return g.crownY - Math.max(MIN_CROWN_GAP * 1.6, free * 0.42) * hh;
  };

  let y = placeTop(h);
  const issues: CropIssue[] = [];

  // Too tight: the ideal frame is larger than the photo. Shrink it (the head
  // gets bigger in the frame) and report it.
  if (w > srcW || h > srcH) {
    const s = Math.min(srcW / w, srcH / h);
    h *= s;
    w *= s;
    y = placeTop(h);
    issues.push("too-close");
  }

  let x = g.centerX - w / 2;
  if (x < 0) { if (x < -0.01 * w) issues.push("no-room-sides"); x = 0; }
  if (x + w > srcW) { if (x + w - srcW > 0.01 * w) issues.push("no-room-sides"); x = srcW - w; }
  if (y < 0) { if (y < -0.01 * h) issues.push("no-room-top"); y = 0; }
  if (y + h > srcH) { if (y + h - srcH > 0.01 * h) issues.push("no-room-bottom"); y = srcH - h; }
  x = Math.max(0, x);
  y = Math.max(0, y);

  const rect = { x: Math.round(x), y: Math.round(y), w: Math.floor(Math.min(w, srcW)), h: Math.floor(Math.min(h, srcH)) };
  rect.x = Math.max(0, Math.min(rect.x, srcW - rect.w));
  rect.y = Math.max(0, Math.min(rect.y, srcH - rect.h));
  const headFrac = (g.chinY - topY) / rect.h;
  const crownAt = (g.crownY - rect.y) / rect.h;
  const chinAt = (g.chinY - rect.y) / rect.h;
  const eyeAt = (g.eyeY - rect.y) / rect.h;
  const eyeFrac = 1 - eyeAt;

  const tol = 0.01;
  if (headFrac < frame.head[0] - tol || headFrac > frame.head[1] + tol) issues.push("head-size");
  if (frame.eyeFromBottom && (eyeFrac < frame.eyeFromBottom[0] - tol || eyeFrac > frame.eyeFromBottom[1] + tol)) issues.push("eye-line");

  const unique = [...new Set(issues)];
  const fits = crownAt >= 0.005 && chinAt <= 0.995 && !unique.includes("head-size") && !unique.includes("eye-line") && !unique.includes("no-room-top");
  return { rect, headFrac, eyeFrac, topMarginFrac: crownAt, crownAt, chinAt, eyeAt, fits, issues: unique };
}

/** Plain-language fix for a crop issue. */
export function cropIssueText(i: CropIssue): string {
  switch (i) {
    case "too-close":
      return "You're too close to the camera. Step back or zoom out so there's space around your head and shoulders.";
    case "no-room-top":
      return "There isn't enough space above your head. Lower the camera a little or step back.";
    case "no-room-bottom":
      return "Your chin and shoulders are too close to the bottom edge. Raise the camera a little or step back.";
    case "no-room-sides":
      return "Your face is too close to the side of the photo. Centre yourself in the frame.";
    case "head-size":
      return "Your head can't be sized correctly from this photo. Step back so your whole head and shoulders are in view.";
    case "eye-line":
      return "Your eyes can't be placed at the right height from this photo. Centre your face and leave room above your head.";
  }
}

/** "35 x 45 mm", "2 x 2 in (51 x 51 mm)". */
export function printLabel(s: PassportSpec): string | null {
  if (!s.print) return null;
  const { widthMm: w, heightMm: h } = s.print;
  if (w === 51 && h === 51) return "2 x 2 in (51 x 51 mm)";
  return `${w} x ${h} mm`;
}

export function digitalLabel(s: PassportSpec): string {
  const d = digitalSize(s);
  return `${d.widthPx} x ${d.heightPx} px`;
}

export function fileLimitLabel(s: PassportSpec): string | null {
  const d = s.digital;
  if (!d || (!d.minKb && !d.maxKb)) return null;
  const fmt = (kb: number) => (kb >= 1024 ? `${Math.round((kb / 1024) * 10) / 10} MB` : `${kb} KB`);
  if (d.minKb && d.maxKb) return `${fmt(d.minKb)} to ${fmt(d.maxKb)}`;
  if (d.maxKb) return `up to ${fmt(d.maxKb)}`;
  return `at least ${fmt(d.minKb!)}`;
}

export function headLabel(s: PassportSpec): string {
  const parts: string[] = [];
  if (s.headHeightMm) parts.push(`${s.headHeightMm[0]}-${s.headHeightMm[1]} mm`);
  if (s.headHeightPct) parts.push(`${s.headHeightPct[0]}-${s.headHeightPct[1]}% of the height`);
  const to = s.headMeasure === "hairline" ? "chin to hairline" : "chin to crown";
  if (!parts.length) return `Not published (we use ${ICAO_HEAD[0]}-${ICAO_HEAD[1]}%)`;
  return `${parts.join(", ")}, ${to}${s.headAssumed ? " (not published; our safe range)" : ""}`;
}

/** Print-sheet layout: 4 x 6 in at 300 dpi, as many copies as fit. */
export function sheetLayout(spec: PassportSpec): { sheetW: number; sheetH: number; cols: number; rows: number; tileW: number; tileH: number } | null {
  if (!spec.print) return null;
  const tileW = mmToPx(spec.print.widthMm, 300);
  const tileH = mmToPx(spec.print.heightMm, 300);
  const fit = (sw: number, sh: number) => ({ cols: Math.floor(sw / tileW), rows: Math.floor(sh / tileH) });
  const land = fit(1800, 1200);
  const port = fit(1200, 1800);
  const useLand = land.cols * land.rows >= port.cols * port.rows;
  const g = useLand ? land : port;
  return { sheetW: useLand ? 1800 : 1200, sheetH: useLand ? 1200 : 1800, cols: g.cols, rows: g.rows, tileW, tileH };
}
