let sink: ((shapeId: string) => void) | undefined;

export const noteRender = (shapeId: string): void => {
  if (sink) sink(shapeId);
};

export const setRenderSink = (next: ((shapeId: string) => void) | undefined): void => {
  sink = next;
};
