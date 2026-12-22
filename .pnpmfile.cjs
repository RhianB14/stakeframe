// Better Auth's optional CLI/test integrations are unused by this application.
// Avoid carrying workspace development tools into its production dependency graph.
module.exports = {
  hooks: {
    readPackage(manifest) {
      if (
        manifest.name === 'better-auth' &&
        ['1.7.3', '1.7.7', '1.7.16'].includes(manifest.version)
      ) {
        for (const name of ['drizzle-kit', 'vitest']) {
          if (manifest.peerDependenciesMeta?.[name]?.optional !== true) {
            throw new Error(`Expected an optional Better Auth peer: ${name}`);
          }
          delete manifest.peerDependencies[name];
          delete manifest.peerDependenciesMeta[name];
        }
      }
      // Polymarket dependency types use the workspace compiler at build time.
      const compilerPeers = {
        viem: ['2.58.10'],
        ox: ['0.14.67', '0.14.71'],
        abitype: ['1.2.3', '1.3.0'],
      };
      if (compilerPeers[manifest.name]?.includes(manifest.version)) {
        delete manifest.peerDependencies?.typescript;
        delete manifest.peerDependenciesMeta?.typescript;
      }
      return manifest;
    },
  },
};
