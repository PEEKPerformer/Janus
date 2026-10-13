/* eslint-disable @typescript-eslint/no-require-imports */
/* global describe, it, expect */
const { addPodsDeploymentTarget } = require("../withIosDeploymentTarget");

const PODFILE = `target 'Janus' do
  post_install do |installer|
    react_native_post_install(
      installer,
      config[:reactNativePath],
      :mac_catalyst_enabled => false,
    )
  end
end
`;

describe("addPodsDeploymentTarget", () => {
  it("inserts the pod bump after react_native_post_install", () => {
    const out = addPodsDeploymentTarget(PODFILE, "17.0");
    const rn = out.indexOf("react_native_post_install(");
    const bump = out.indexOf("installer.pods_project.targets.each");
    expect(rn).toBeGreaterThan(-1);
    expect(bump).toBeGreaterThan(out.indexOf("    )\n", rn));
    expect(out).toContain("Gem::Version.new('17.0')");
    expect(out.trimEnd().endsWith("  end\nend")).toBe(true);
  });

  it("is idempotent and replaces an older target", () => {
    const once = addPodsDeploymentTarget(PODFILE, "16.0");
    expect(addPodsDeploymentTarget(once, "16.0")).toBe(once);
    const bumped = addPodsDeploymentTarget(once, "17.0");
    expect(bumped).toBe(addPodsDeploymentTarget(PODFILE, "17.0"));
    expect(bumped).not.toContain("'16.0'");
  });

  it("fails loudly when the Podfile template changes", () => {
    expect(() =>
      addPodsDeploymentTarget("target 'Janus' do\nend\n", "17.0"),
    ).toThrow(/react_native_post_install/);
  });
});
