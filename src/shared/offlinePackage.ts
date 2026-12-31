// Replaced by a compile-time literal only in scripts/package-offline.mjs.
// The ordinary editor and source tests retain their existing defaults.
declare const __N364_OFFLINE_PACKAGE__: boolean;
export const offlinePackage =
  typeof __N364_OFFLINE_PACKAGE__ !== 'undefined' && __N364_OFFLINE_PACKAGE__;
