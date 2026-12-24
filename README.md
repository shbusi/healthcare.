# Bill Decoder

미국 의료비 청구서(Itemized bill / EOB)를 쉬운 영어로 풀어 주고, 흔한 청구 문제를 짚어 주고, 이의신청·요청 편지 초안을 만들어 주는 **비의료 행정 도구**입니다.

## 기능

1. **Decode a bill** — 청구서 줄을 붙여 넣으면 날짜·코드·수량·금액을 읽어 코드 범위별 일반 분류를 보여 주고, 확인할 점을 표시합니다.
   - 같은 날짜의 중복 코드, 높은 등급의 방문 코드, 코드 없는 줄, 합계 불일치
   - **메디케어 하루 수량 한도 초과** (CMS 공개 MUE 표 기준, 한도 자료가 없는 코드는 4단위 이상일 때 표시)
   - **메디케어 기준가 비교** (CMS 의사 수가표의 전국 기준 금액을 줄마다 표시하고 합계를 청구액과 비교)
   - **공식 코드 설명** (약품·물품 등 문자로 시작하는 코드), **병원 조회** (비영리 여부와 재정 지원 의무 안내)
   - 응급·구급차 청구에 대한 No Surprises Act 안내, EOB 대조, 재정 지원 안내
2. **Write a letter** — 편지 5종: 항목별 청구서 요청, 청구 오류 이의 제기, 가격 인하 요청(메디케어 기준가 자동 삽입), 보험 거절 이의신청(사유 5종), 재정 지원·분할 납부 요청. 표시된 항목이 이의 제기 편지에 자동으로 들어갑니다. 보험 거절 이의신청에서는 보험사를 검색해 그 보험사의 거절률과 이의신청 번복률을 볼 수 있습니다.
3. **Glossary** — 청구 용어와 자주 나오는 거절 코드(CO-45, CO-50, PR-1 등) 검색.

## 설계 원칙

- **서버 없음.** 정적 파일(`index.html`, `styles.css`, `app.js`, `data*.js`)이며, 입력 내용은 브라우저 밖으로 나가지 않습니다. CSP `connect-src 'none'`으로 네트워크 전송을 막았고 localStorage도 쓰지 않습니다.
- **비의료 포지셔닝.** 진료의 적절성을 판단하지 않으며, 표시는 "틀렸다"가 아니라 "물어볼 점"입니다. 모든 화면 하단에 면책 문구가 있습니다.
- **코드 설명은 범위별 일반 분류.** CPT 공식 설명문은 AMA 저작물이라 포함하지 않았습니다.

## 공개 데이터

`data.js`는 미국 CMS(메디케어·메디케이드 서비스 센터)가 공개한 파일에서 `tools/build-data.js`로 만든 것입니다.

| 자료 | 쓰임 | 갱신 주기 |
|---|---|---|
| PFS Relative Value File (`PPRRVU*.csv`) | 코드별 메디케어 의사 수가 (RVU 합계 × 환산계수) | 연 1회 + 분기 수정 |
| NCCI Medically Unlikely Edits (의사·외래병원) | 코드별 하루 최대 수량 | 분기 |

| HCPCS Level II 설명 (NLM Clinical Tables API) | 약품·물품·구급차 코드 7,449개의 공식 설명 → `data-hcpcs.js` | 분기 |
| Hospital General Information (CMS Provider Data API) | 병원 5,435곳의 이름·소재지·소유 형태 → `data-hospitals.js` | 분기 |

| Transparency in Coverage PUF (CMS 거래소 공개 파일) | 보험사 134곳(29개 주)의 청구 거절 건수, 이의신청 건수와 번복 건수 → `data-insurers.js` | 연 1회 |

위 두 줄은 API로 받습니다: `node tools/fetch-api-data.js` (프록시 환경에서는 앞에 `NODE_USE_ENV_PROXY=1`).

- 코드와 CMS가 정한 숫자만 담았고, 코드 설명문은 복사하지 않았습니다. 다만 CMS 파일에는 CPT 코드가 AMA 저작물이라는 고지가 붙어 있으므로, 상업 서비스로 공개하기 전에 AMA 라이선스 필요 여부를 확인해야 합니다.
- 메디케어 수가는 의사 진료비 기준입니다. 병원 시설 사용료(OPPS)와 검사실 수가(CLFS)는 아직 넣지 않아, 검사 코드에는 기준가가 표시되지 않습니다.

```sh
python3 tools/build-insurers.py transparency-in-coverage-puf.xlsx "출처 표시 문구"   # openpyxl 필요
node tools/build-data.js PPRRVU2027_Jan.csv MCR_MUE_PractitionerServices_*.csv MCR_MUE_OutpatientHospitalServices_*.csv "출처 표시 문구"
```

## 실행

```sh
open index.html        # 또는 아무 정적 호스팅(GitHub Pages, Cloudflare Pages)에 그대로 배포
node test.js           # 파서·점검·편지 테스트
node build.js          # guides/ 편지 템플릿 페이지 재생성 (app.js의 편지 문구를 바꾼 뒤 실행)
```
