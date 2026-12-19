Pod::Spec.new do |s|
  s.name = 'PaseoTextLayout'
  s.version = '0.1.0'
  s.summary = 'Text positions for selecting across transcript rows'
  s.description = 'Measures visible text lines and insertion positions in thread messages.'
  s.license = 'Apache-2.0'
  s.author = 'Paseo'
  s.homepage = 'https://paseo.sh'
  s.platforms = { :ios => '15.1' }
  s.swift_version = '5.9'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
  s.source_files = '**/*.swift'
end
