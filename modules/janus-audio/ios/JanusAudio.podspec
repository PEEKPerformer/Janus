Pod::Spec.new do |s|
  s.name           = 'JanusAudio'
  s.version        = '1.0.0'
  s.summary        = 'Audio-session policy for Janus video playback'
  s.description    = 'Puts the app in the playback category for the Reel (plays with the Silent switch on) and hands audio back to other apps when it closes.'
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
