require 'xcodeproj'
p = Xcodeproj::Project.new('Drv.xcodeproj')
t = p.new_target(:ui_test_bundle, 'Drv', :ios, '17.0')
t.add_file_references([p.new_file('Tests/Driver.swift')])
t.build_configurations.each { |c| c.build_settings.merge!('PRODUCT_BUNDLE_IDENTIFIER'=>'local.uc.drv','GENERATE_INFOPLIST_FILE'=>'YES','SWIFT_VERSION'=>'5.0','TARGETED_DEVICE_FAMILY'=>'1,2','CODE_SIGN_IDENTITY'=>'-','CODE_SIGNING_REQUIRED'=>'NO') }
p.save
s = Xcodeproj::XCScheme.new; s.add_test_target(t); s.save_as(p.path, 'Drv')
