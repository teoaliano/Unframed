export const TEXT_BOX_SIZE = { w: 480, h: 400 } as const;
export const TEXT_BOX_MIN = { w: 200, h: 160 } as const;
export const TEXT_BOX_CHROME = { w: 84, h: 100 } as const;

export const textBoxTextWidth = (width: number): number => Math.max(1, width - TEXT_BOX_CHROME.w);

export const textBoxWidthOfPrompt = (width: number): number => Math.max(TEXT_BOX_MIN.w, width + TEXT_BOX_CHROME.w);

export const textBoxHeightOfText = (textHeight: number): number => Math.min(TEXT_BOX_SIZE.h, Math.max(TEXT_BOX_MIN.h, Math.ceil(textHeight + TEXT_BOX_CHROME.h)));

export const clampTextBoxSize = (size: { readonly w: number; readonly h: number }): { w: number; h: number } => ({
  w: Math.max(TEXT_BOX_MIN.w, size.w),
  h: Math.max(TEXT_BOX_MIN.h, size.h),
});
