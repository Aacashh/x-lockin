
const unsupported = () => { throw new Error('Use the extension-owned ONNX provider.'); };
export const loadNodeBundle = unsupported, createNodeProvider = unsupported;
export const loadWebBundle = unsupported, createWebProvider = unsupported;
