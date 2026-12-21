import {
  AlignmentType,
  BorderStyle,
  Document,
  LevelFormat,
  Packer,
  Paragraph,
  TextRun,
  convertInchesToTwip,
} from 'docx';
import type { ResumeFormatMeta } from './resume-structure';
import { parseResumeBlocks } from './resume-structure';
import {
  BODY_SIZE,
  BOTTOM_MARGIN,
  LEFT,
  LINE_HEIGHT,
  NAME_SIZE,
  PAGE_HEIGHT,
  PAGE_WIDTH,
  RESUME_ACCENT,
  RULE_RIGHT,
  SECTION_TITLES,
  TOP_NAME_Y,
  defaultResumeEducation,
  defaultResumeHeader,
  projectSectionTitle,
  type ResumeDraft,
} from './resume-template';

const FONT = 'Calibri';
const BODY = 22;
const SECTION = 22;

function sectionParagraph(text: string) {
  return new Paragraph({
    children: [
      new TextRun({
        text: text.toUpperCase(),
        bold: true,
        font: FONT,
        size: SECTION,
        allCaps: true,
      }),
    ],
    spacing: { before: 180, after: 80, line: 240 },
    border: {
      bottom: { style: BorderStyle.SINGLE, size: 4, color: '444444', space: 4 },
    },
  });
}

function bodyParagraph(text: string, opts?: { bold?: boolean; center?: boolean; after?: number }) {
  return new Paragraph({
    alignment: opts?.center ? AlignmentType.CENTER : AlignmentType.LEFT,
    children: [
      new TextRun({
        text,
        font: FONT,
        size: BODY,
        bold: opts?.bold,
      }),
    ],
    spacing: { after: opts?.after ?? 60, line: 240 },
  });
}

function bulletParagraph(text: string) {
  return new Paragraph({
    numbering: { reference: 'resume-bullets', level: 0 },
    children: [new TextRun({ text, font: FONT, size: BODY })],
    spacing: { after: 40, line: 240 },
  });
}

export async function textToDocxBuffer(
  text: string,
  formatMeta?: ResumeFormatMeta
): Promise<Buffer> {
  const blocks = parseResumeBlocks(text, formatMeta);
  const children: Paragraph[] = [];
  let headerCount = 0;

  for (const block of blocks) {
    if (block.type === 'header') {
      const idx = headerCount++;
      children.push(
        bodyParagraph(block.text, {
          bold: block.primary,
          center: block.center,
          after: idx === 0 ? 120 : 40,
        })
      );
    } else if (block.type === 'section') {
      children.push(sectionParagraph(block.text));
    } else if (block.type === 'bullet') {
      children.push(bulletParagraph(block.text));
    } else {
      children.push(bodyParagraph(block.text));
    }
  }

  const doc = new Document({
    numbering: {
      config: [
        {
          reference: 'resume-bullets',
          levels: [
            {
              level: 0,
              format: LevelFormat.BULLET,
              text: '\u2022',
              alignment: AlignmentType.LEFT,
              style: {
                paragraph: {
                  indent: { left: convertInchesToTwip(0.25), hanging: convertInchesToTwip(0.15) },
                },
              },
            },
          ],
        },
      ],
    },
    sections: [
      {
        properties: {
          page: {
            size: {
              width: convertInchesToTwip(8.5),
              height: convertInchesToTwip(11),
            },
            margin: {
              top: convertInchesToTwip(0.5),
              bottom: convertInchesToTwip(0.5),
              left: convertInchesToTwip(0.5),
              right: convertInchesToTwip(0.5),
            },
          },
        },
        children,
      },
    ],
  });

  return Buffer.from(await Packer.toBuffer(doc));
}

const TEMPLATE_FONT = 'Cambria';
const LINE_TWIP = Math.round(LINE_HEIGHT * 20);
const BODY_HALF_POINTS = BODY_SIZE * 2;
const NAME_HALF_POINTS = NAME_SIZE * 2;
const ACCENT = RESUME_ACCENT.replace('#', '');

function ptToTwip(pt: number) {
  return Math.round(pt * 20);
}

function templateRun(
  text: string,
  opts?: { bold?: boolean; italics?: boolean; size?: number; color?: string }
) {
  return new TextRun({
    text,
    font: TEMPLATE_FONT,
    size: opts?.size ?? BODY_HALF_POINTS,
    bold: opts?.bold,
    italics: opts?.italics,
    color: opts?.color,
  });
}

function templateParagraph(
  children: TextRun[],
  opts?: { center?: boolean; before?: number; after?: number }
) {
  return new Paragraph({
    alignment: opts?.center ? AlignmentType.CENTER : AlignmentType.LEFT,
    spacing: {
      before: opts?.before ?? 0,
      after: opts?.after ?? 0,
      line: LINE_TWIP,
      lineRule: 'exact',
    },
    children,
  });
}

function templateSection(title: string) {
  return new Paragraph({
    spacing: { before: ptToTwip(8), after: 0, line: LINE_TWIP, lineRule: 'exact' },
    border: {
      top: { style: BorderStyle.SINGLE, size: 8, color: '888888', space: 1 },
    },
    children: [templateRun(title, { bold: true, italics: true, color: ACCENT })],
  });
}

function templateBullet(text: string) {
  return new Paragraph({
    spacing: { before: 0, after: 0, line: LINE_TWIP, lineRule: 'exact' },
    indent: { left: ptToTwip(11), hanging: ptToTwip(11) },
    children: [templateRun(`- ${text}`)],
  });
}

/** One-page Cambria resume matching the PDF template, not the legacy Calibri export. */
export async function draftToDocxBuffer(draft: ResumeDraft): Promise<Buffer> {
  const header = draft.header ?? defaultResumeHeader();
  const education = draft.education ?? defaultResumeEducation();
  const children: Paragraph[] = [];

  if (header.name.trim()) {
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { before: 0, after: 0, line: Math.round(29.4 * 20), lineRule: 'exact' },
        border: {
          top: { style: BorderStyle.SINGLE, size: 8, color: ACCENT, space: 1 },
          bottom: { style: BorderStyle.SINGLE, size: 8, color: ACCENT, space: 1 },
          left: { style: BorderStyle.SINGLE, size: 8, color: ACCENT, space: 1 },
          right: { style: BorderStyle.SINGLE, size: 8, color: ACCENT, space: 1 },
        },
        children: [templateRun(header.name, { bold: true, size: NAME_HALF_POINTS, color: ACCENT })],
      })
    );
  }
  if (header.location.trim()) {
    children.push(templateParagraph([templateRun(header.location)], { center: true }));
  }
  if (header.contact.trim()) {
    children.push(templateParagraph([templateRun(header.contact)], { center: true }));
  }

  children.push(templateSection(SECTION_TITLES.profile));
  if (draft.profile.trim()) {
    children.push(templateParagraph([templateRun(draft.profile)]));
  }

  children.push(templateSection(SECTION_TITLES.education));
  if (`${education.schoolBold}${education.schoolRest}`.trim()) {
    children.push(
      templateParagraph([
        templateRun(education.schoolBold, { bold: true }),
        templateRun(education.schoolRest),
      ])
    );
  }
  if (education.degree.trim()) {
    children.push(templateParagraph([templateRun(education.degree, { bold: true })]));
  }
  if (education.minors.trim()) {
    children.push(templateParagraph([templateRun(education.minors)]));
  }

  children.push(templateSection(SECTION_TITLES.experience));
  for (const job of draft.experience) {
    children.push(
      templateParagraph([
        templateRun(job.company, { bold: true }),
        templateRun(job.locationDates),
      ])
    );
    for (const role of job.roles) {
      if (role.title.trim()) {
        children.push(
          new Paragraph({
            spacing: { before: 0, after: 0, line: LINE_TWIP, lineRule: 'exact' },
            children: [templateRun(role.title, { italics: true })],
          })
        );
      }
      for (const bullet of role.bullets) {
        if (bullet.text.trim()) children.push(templateBullet(bullet.text));
      }
    }
  }

  children.push(templateSection(projectSectionTitle(draft)));
  for (const project of draft.projects) {
    if (project.title.trim()) {
      children.push(
        new Paragraph({
          spacing: { before: 0, after: 0, line: LINE_TWIP, lineRule: 'exact' },
          children: [templateRun(project.title, { italics: true })],
        })
      );
    }
    if (project.subtitle?.trim()) {
      children.push(templateParagraph([templateRun(project.subtitle, { italics: true })]));
    }
    for (const bullet of project.bullets) {
      if (bullet.text.trim()) children.push(templateBullet(bullet.text));
    }
  }

  children.push(templateSection(SECTION_TITLES.skills));
  draft.skills.forEach((group, idx) => {
    children.push(
      templateParagraph([templateRun(group.heading, { italics: true })], {
        center: true,
        before: idx > 0 ? LINE_TWIP : 0,
      })
    );
    const items = group.items.map((item) => item.trim()).filter(Boolean).join(' | ');
    if (items) children.push(templateParagraph([templateRun(items)], { center: true }));
  });

  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            size: {
              width: ptToTwip(PAGE_WIDTH),
              height: ptToTwip(PAGE_HEIGHT),
            },
            margin: {
              top: ptToTwip(TOP_NAME_Y),
              bottom: ptToTwip(BOTTOM_MARGIN),
              left: ptToTwip(LEFT),
              right: ptToTwip(PAGE_WIDTH - RULE_RIGHT),
            },
          },
        },
        children,
      },
    ],
  });

  return Buffer.from(await Packer.toBuffer(doc));
}
