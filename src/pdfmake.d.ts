declare module "pdfmake/build/pdfmake.js" {
  const pdf: {
    addVirtualFileSystem(fonts: Record<string, string>): void;
    createPdf(doc: { content: object[]; [key: string]: unknown }): { getBase64(): Promise<string> };
  };
  export default pdf;
}

declare module "pdfmake/build/vfs_fonts.js" {
  const fonts: Record<string, string>;
  export default fonts;
}
