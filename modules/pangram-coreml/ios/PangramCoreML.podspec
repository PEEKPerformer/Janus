Pod::Spec.new do |s|
  s.name           = 'PangramCoreML'
  s.version        = '1.0.0'
  s.summary        = 'On-device Core ML (Neural Engine) engine for AI Lens'
  s.description    = 'Compiles and runs the rehydrated Open Pangram MLProgram on the ANE.'
  s.author         = 'Janus'
  s.homepage       = 'https://github.com/PEEKPerformer/Janus'
  s.license        = { :type => 'AGPL-3.0' }
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.4'
  s.source         = { git: 'https://github.com/PEEKPerformer/Janus' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = "**/*.{h,m,swift}"
end
