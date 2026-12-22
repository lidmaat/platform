{
  description = "Lidmaat — open-source ticketing for non-profits";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { nixpkgs, ... }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin" ];
      forAll = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      devShells = forAll (pkgs: {
        default = pkgs.mkShell {
          packages = [
            pkgs.nodejs_26
            pkgs.pnpm # packageManager in package.json names the version CI and Docker use
            pkgs.postgresql_18 # psql client for debugging
          ];
          # End-to-end tests (pnpm e2e) use the browsers from nixpkgs; @playwright/test in
          # package.json is pinned to the same version (${pkgs.playwright-driver.version}).
          PLAYWRIGHT_BROWSERS_PATH = pkgs.playwright-driver.browsers;
          PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "true";
        };
      });
    };
}
