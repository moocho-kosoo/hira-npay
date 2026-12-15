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

## 빌드 상태 (2026-12-15)
- 로컬 빌드 환경 설치 완료: ~/workspace/android-toolchain/ (Temurin JDK 21, Android SDK 36, Gradle 9.8.2, 로컬 Maven 저장소)
- 이 실행 환경은 Java 프로세스의 TCP 연결이 차단돼 있어 Gradle 의존성 다운로드와 Worker Daemon 통신이 막힌다. 의존성은 curl로 로컬 Maven 저장소에 채워 오프라인으로 우회했고, 설정·리소스 처리 단계까지 통과했다. 마지막 막힌 지점은 :capacitor-android:compileDebugJavaWithJavac의 Gradle Worker Daemon 연결이다.
- 해결 방법 중 하나: Muse 설정에서 Direct network protocols의 other_tcp를 Ask로 허용하거나, GitHub Actions 워크플로(.github/workflows/build-android.yml, 로컬에만 있음)를 workflow 권한 있는 계정으로 올리거나, 일반 PC에서 ./gradlew assembleDebug bundleRelease 실행.
