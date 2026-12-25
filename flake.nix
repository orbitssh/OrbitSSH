{
  description = "OrbitSSH packages";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs =
    { self, nixpkgs }:
    let
      supportedSystems = [
        "x86_64-linux"
        "aarch64-linux"
      ];

      forAllSystems = nixpkgs.lib.genAttrs supportedSystems;
    in
    {
      packages = forAllSystems (
        system:
        let
          pkgs = import nixpkgs { inherit system; };
        in
        rec {
          orbitssh = pkgs.callPackage ./nix/package.nix { };
          # Preserve the old attribute name, but never fetch the upstream app.
          netcatty = orbitssh;
          default = orbitssh;
        }
      );

      apps = forAllSystems (system: {
        orbitssh = {
          type = "app";
          program = "${nixpkgs.lib.getExe self.packages.${system}.orbitssh}";
        };
        netcatty = self.apps.${system}.orbitssh;
        default = self.apps.${system}.orbitssh;
      });
    };
}
