# 비급여 진료비 조회 안드로이드 앱

Capacitor 9 기반. 웹 자산은 www/에 있고 API는 https://hira-npay.onrender.com 을 호출한다.

## 구성
- 앱 ID: com.kosoo.hiranpay
- 타깃 API: 37 (Play 요구 36 이상 충족)
- 앱 전용 기능: 즐겨찾기(기기 내 저장), 최근 조회, 결과 공유, 오프라인 안내
- AdMob: @capacitor-community/admob 연결됨. 현재 Google 공식 테스트 앱/광고 ID 사용 중
  - 테스트 앱 ID 위치: android/app/src/main/AndroidManifest.xml, capacitor.config.json
  - 테스트 배너 ID 위치: www/app.js initAds()
  - 실제 ID 발급 후 세 곳 교체하고 initializeForTesting/isTesting을 false로 변경

## 빌드
빌드 환경: ~/workspace/android-toolchain/ (JDK + Android SDK)
JAVA_HOME과 ANDROID_HOME을 지정한 뒤:
  npx cap sync android
  cd android && ./gradlew assembleDebug   # 디버그 APK
  cd android && ./gradlew bundleRelease   # 릴리스 AAB (서명 설정 필요)

## 개인정보처리방침
https://hira-npay.onrender.com/privacy.html
