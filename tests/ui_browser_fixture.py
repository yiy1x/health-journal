import argparse
import datetime
import struct
import tempfile
import uuid
import zlib

from health_journal.demo import seed_demo
from health_journal.server import create_server
from tests.test_cloud import REPORT


def report_image():
    width, height = 720, 840
    pixels = bytearray([250, 252, 250] * width * height)
    glyphs = {
        'S': ['11111', '10000', '10000', '11111', '00001', '00001', '11111'],
        'Y': ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
        'N': ['10001', '11001', '11001', '10101', '10011', '10011', '10001'],
        'T': ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
        'H': ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
        'E': ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
        'I': ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
        'C': ['11111', '10000', '10000', '10000', '10000', '10000', '11111'],
        'L': ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
        'A': ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
        'B': ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
        '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
        '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
        '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
        '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
        '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
        '5': ['11111', '10000', '10000', '11110', '00001', '00001', '11110'],
        '6': ['01110', '10000', '10000', '11110', '10001', '10001', '01110'],
        '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
        '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
        '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
        '.': ['00000', '00000', '00000', '00000', '00000', '00100', '00100'],
        '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
    }

    def rectangle(left, top, box_width, box_height, color):
        row = bytes(color) * box_width
        for vertical in range(top, top + box_height):
            offset = (vertical * width + left) * 3
            pixels[offset:offset + len(row)] = row

    def label(value, top, scale=4):
        for index, character in enumerate(value):
            for vertical, line in enumerate(glyphs.get(character, [])):
                for horizontal, bit in enumerate(line):
                    if bit == '1':
                        rectangle(40 + index * scale * 6 + horizontal * scale, top + vertical * scale, scale, scale, (35, 75, 64))

    rectangle(24, 28, 672, 108, (225, 237, 230))
    label('SYNTHETIC LAB', 60, 6)
    for index, value in enumerate(('1   5.2    3.9-6.1', '2   6.8    3.9-6.1', '3   5.4    3.9-6.1')):
        top = 210 + index * 155
        rectangle(28, top - 16, 660, 80, (239, 244, 240))
        label(value, top)
    label('SYNTHETIC', 748)

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)

    scanlines = b''.join(b'\x00' + pixels[offset:offset + width * 3] for offset in range(0, len(pixels), width * 3))
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(scanlines)) + chunk(b'IEND', b'')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8772)
    parser.add_argument('--empty', action='store_true')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='health-ui-synthetic-') as directory:
        server = create_server(directory, args.port)
        if not args.empty:
            seed_demo(server.store)
            image = server.store.add_document('合成验收_非真实检查.png', report_image())
            today = datetime.date.today()
            yesterday = (today - datetime.timedelta(days=1)).isoformat()
            server.store.save_record({'kind': 'symptom', 'title': '【合成】当天症状，仅供界面验收', 'date': today.isoformat(), 'department': '全科', 'source_label': '程序生成的测试记录', 'data': {'severity': 2, 'status': 'ongoing', 'red_flags': False}})
            server.store.save_record({'kind': 'medication', 'title': '【合成】测试药物（非真实处方）', 'date': yesterday, 'department': '全科', 'data': {'dose': '合成剂量占位，不是用药建议', 'frequency': '合成频次占位', 'prescriber': '程序生成的测试来源', 'status': 'active', 'start_date': yesterday, 'end_date': ''}})
            server.store.save_record({'kind': 'observation', 'title': '合成单次指标', 'date': today.isoformat(), 'verification': 'verified', 'document_id': image['id'], 'data': {'value': 6.8, 'unit': 'mmol/L', 'reference_low': 3.9, 'reference_high': 6.1, 'lab': '合成机构'}})
            for days, note in ((1, '【合成】燕麦粥、鸡蛋'), (0, '【合成】豆浆、全麦面包')):
                server.food.save({'id': str(uuid.uuid4()), 'date': (today - datetime.timedelta(days=days)).isoformat(), 'meal': 'breakfast', 'note': note, 'document_id': image['id']})
            source = {key: image[key] for key in ('id', 'filename', 'mime', 'sha256', 'size')}
            server.store.save_analysis('document', REPORT, {'provider': 'synthetic', 'endpoint': 'offline fixture', 'model': 'synthetic-no-network', 'source': source, 'submitted_text': '合成摘录核对测试'})
        print(f'http://127.0.0.1:{args.port} — 临时合成界面验收，不读取私人档案', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.server_close()


if __name__ == '__main__':
    main()
