Pod::Spec.new do |s|
  s.name           = 'JanusNotify'
  s.version        = '1.0.0'
  s.summary        = 'Local inbox notifications and environment checks for Janus'
  s.description    = 'Posts threaded local notifications (per account) and reports whether Janus runs inside LiveContainer.'
  s.author         = 'Janus'
  s.homepage       = 'https://github.com/PEEKPerformer/Janus'
  s.license        = { :type => 'AGPL-3.0' }
  s.platforms      = { :ios => '17.0' }
  s.swift_version  = '5.4'
  s.source         = { git: 'https://github.com/PEEKPerformer/Janus' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = "**/*.{h,m,swift}"
end
