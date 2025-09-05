import axios from 'axios';
import { Canvas, createCanvas } from "canvas";
import { execa } from 'execa';
import fs from "fs";
import path from 'path';
import util from 'util'
const writeFile = util.promisify(fs.writeFile);
const deleteFile = util.promisify(fs.unlink);

interface Node {
    slug: string,
    title: string,
    views: string,
    duration: number,

}

interface Edge {
    node: Node
}

enum Filter {
    LAST_DAY = "LAST_DAY",
    LAST_WEEK = "LAST_WEEK",
    LAST_MONTH = "LAST_MONTH",
    ALL_TIME = "ALL_TIME"
}

function filterToString(filter: Filter) {
    return filter.split('_').map((val: string) => val.charAt(0) + val.slice(1).toLowerCase()).join(' ')
}

const config =
{
    headers: {
        "Client-Id": "kimne78kx3ncx6brgo4mv6wki5h1ko",
        "X-User-Id": "2",
        "Content-Type": "application/json",
        "Accept": "*/*",
        "Accept-Language": "en-US,en;q=0.9",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
        "Origin": "https://www.twitch.tv",
        "Referer": "https://www.twitch.tv/",
    }
}

function getSlugOp(slug: string) {
    return [{ "operationName": "VideoPlayerStreamInfoOverlayClip", "variables": { "slug": slug }, "extensions": { "persistedQuery": { "version": 1, "sha256Hash": "423d17411d673cffa7c8c27f1ccd03c6b56c6f6254de7f25c74de56a61f9a4a1" } } }, { "operationName": "Settings_ChannelClipsSettings", "variables": { "channelLogin": "" }, "extensions": { "persistedQuery": { "version": 1, "sha256Hash": "175b8af7956bf19f3228f8819ab9baf3d3759a78144cf2cd4004acf4df56724b" } } }, { "operationName": "VideoAccessToken_Clip", "variables": { "platform": "web", "slug": slug }, "extensions": { "persistedQuery": { "version": 1, "sha256Hash": "4195bb9b63a5de46109db204e154d6c20101dc4f4774e968de1755dfb02a80ed" } } }]
}

function getClipsOp(username: string, filter: Filter, numClips: number) {
    return [{ "operationName": "ClipsCards__User", "variables": { "login": username, "limit": numClips, "criteria": { "filter": filter.toString(), "shouldFilterByDiscoverySetting": true }, "cursor": null }, "extensions": { "persistedQuery": { "version": 1, "sha256Hash": "4eb8f85fc41a36c481d809e8e99b2a32127fdb7647c336d27743ec4a88c4ea44" } } }]
}

async function GetLinkFromSlug(slug: string, quality: number, index: number) {
    let res = await axios.post('https://gql.twitch.tv/gql', getSlugOp(slug), config)
    let clipData = res.data[2].data.clip
    let queryParams = "?sig=" + clipData.playbackAccessToken.signature + "&token=" + encodeURIComponent(clipData.playbackAccessToken.value)
    let url = clipData.videoQualities[0].sourceURL as string
    url = url.replace(/video-\d+/, 'video-' + quality)
    url = url + queryParams

    let path = await downloadVideo(url, `./temp/preprocess${generateRandom8DigitNumber()}.ts`)

    return path
}


async function getTopClips(username: string, filter: Filter, numClips: number) {
    let res = await axios.post('https://gql.twitch.tv/gql', getClipsOp(username, filter, numClips), config)
    const clipData = res.data[0].data.user.clips.edges as Edge[]

    var clipLinks = clipData.map((edge: any): Node => (
        {
            slug: edge.node.slug,
            title: edge.node.title,
            views: roundViewCount(edge.node.viewCount),
            duration: edge.node.durationSeconds
        }
    ))

    return clipLinks
}

async function applyOverlays(paths: string[], overlayPaths: string[], width: number, height: number) {
    if (paths.length != overlayPaths.length) {
        throw Error("Unmatched number of overlays and videos")
    }
    console.log('BBBBBBBBBBBBBBBBB ' + paths, overlayPaths)
    const returnPaths = await Promise.all(paths.map(async (vidPath, index) => {
        const outPath = `./temp/scaled${generateRandom8DigitNumber()}.ts`;
        const args = [
            '-i', vidPath,
            '-i', overlayPaths[index] as string,
            '-filter_complex',
            `[0:v]scale=w=${width}:h=${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(${width}-iw)/2:(${height}-ih)/2:color=black[Scaled];[Scaled][1:v]overlay=format=auto[outv]`,
            '-map', '[outv]',
            '-map', '0:a?',
            '-c:v', 'libx264',
            '-preset', 'ultrafast',
            '-crf', '20',
            '-pix_fmt', 'yuv420p',
            '-threads', '8',
            '-c:a', 'aac',
            '-b:a', '128k',
            '-y',
            '-loglevel', 'warning',
            '-f', 'mpegts',
            outPath
        ];

        await execa('ffmpeg', args, { stdio: 'inherit' });

        await deleteFile(vidPath)
        await deleteFile(overlayPaths[index] as string)
        return outPath;
    }));

    return returnPaths;
}

async function downloadVideo(url: string, outPath: string) {
    const args = [
        '-y',
        '-i', url,
        '-c:v', 'libx264',
        '-crf', '20',
        '-preset', 'ultrafast',
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        '-b:a', '128k',
        '-bsf:v', 'h264_mp4toannexb',
        '-loglevel', 'warning',
        outPath
    ];

    console.log(`Downloading ${url} -> ${outPath}`);
    await execa('ffmpeg', args, { stdio: 'inherit' });
    return outPath;
}

async function concatVideos(paths: string[], outPath: string) {
    const concatFile = './temp/concat.txt';
    const fileContent = paths.map(p => `file '${path.resolve(p)}'`).join('\n');
    await fs.promises.writeFile(concatFile, fileContent);

    const args = [
        '-i', `concat:${paths.join('|')}`,
        '-c:v', 'libx264',
        '-preset', 'ultrafast',
        '-crf', '20',
        '-c:a', 'aac',
        '-b:a', '128k',
        '-movflags', 'faststart',
        '-y',
        '-loglevel', 'warning',
        outPath + '.mp4'
    ];

    console.log(`Concatenating videos -> ${outPath}`);
    await execa('ffmpeg', args, { stdio: 'inherit' });
    await Promise.all(paths.map(p => deleteFile(p)));
    await deleteFile(concatFile);
    return outPath;
}

function roundViewCount(count: number) {
    if (count < 1_000) return Math.round(count / 10) * 10 + '';
    if (count < 10_000) return (count / 1_000).toFixed(1) + 'K';
    if (count < 1_000_000) return Math.round(count / 1_000) + 'K';
    if (count < 10_000_000) return (count / 1_000_000).toFixed(1) + 'M';
    if (count < 1_000_000_000) return Math.round(count / 1_000_000) + 'M';
    return '1B+';
}

async function writeBufferToFile(filePath: string, bufferData: Buffer): Promise<string> {
    try {
        await writeFile(filePath, bufferData)
        console.log('Buffer has been written to file successfully (async/await).');
        return filePath
    } catch (err) {
        console.error('Error writing buffer to file:', err);
        return ""
    }
}

var barHeight = 0
var numberLeftOffset = 0
var numberHeightOffset = 0
var numberGap = 0

function preRenderBackground(width: number, height: number, numClips: number, username: string, filter: Filter, numberParams: BaseTextParams[], titleParams: BaseTextParams) {
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext("2d");

    barHeight = height * 0.075;

    ctx.fillStyle = "rgba(0, 0, 0, 0.65)";
    ctx.fillRect(0, 0, width, barHeight);
    ctx.fillRect(0, height - barHeight, width, barHeight);

    ctx.font = `bold ${titleParams.fontSize}px ${titleParams.font}`;
    ctx.fillStyle = `${titleParams.color}`;
    ctx.strokeStyle = 'black'
    ctx.textAlign = "center";
    ctx.textBaseline = "middle"
    ctx.fillStyle = titleParams.color;
    ctx.fillText(`Top ${numClips} ${username.charAt(0).toUpperCase() + username.slice(1)} Clips ${filterToString(filter)}`, width / 2, barHeight * 3, width * 0.85);

    var numberIndex = 0

    numberLeftOffset = width * .125
    numberHeightOffset = height - barHeight - 425
    numberGap = width * .06

    ctx.textAlign = "start";
    ctx.textBaseline = "alphabetic";

    for (let i = 0; i < numClips; i++) {
        var numberData = numberParams[numberIndex] as BaseTextParams
        ctx.fillStyle = `${numberData.color}`;
        ctx.font = `bold ${numberData.fontSize}px ${numberData.font}`;
        numberIndex = (numberIndex + 1) % numberParams.length;
        ctx.fillText(`${i + 1}.`, numberLeftOffset, numberHeightOffset + numberGap * i, width * 0.75);
    }

    return canvas
}

async function preRenderTitles(canvas: Canvas, width: number, clipArray: Node[], clipParams: BaseTextParams[], order: number[]) {
    const ctx = canvas.getContext("2d");
    var titleOverlays = [] as string[]

    ctx.textAlign = "start";
    ctx.textBaseline = "alphabetic";


    for (let i = 0; i < order.length; i++) {
        var clipData = clipParams[order[i] as number % clipParams.length] as BaseTextParams
        var clip = clipArray[order[i] as number] as Node

        ctx.fillStyle = clipData.color;
        ctx.font = `bold ${clipData.fontSize}px ${clipData.font}`;
        ctx.fillText(`${clip.title} - ${clip.views}`, numberLeftOffset + 75, numberHeightOffset + numberGap * (order[i] as number), width * 0.75);

        const buffer = canvas.toBuffer("image/png");

        titleOverlays.push(await writeBufferToFile(`./temp/titleOverlay${generateRandom8DigitNumber()}.png`, buffer))
    }

    return titleOverlays
}

function reorderArray(order: number[], arr: any[]) {
    let newArr = [] as string[]
    order.forEach((pos: number) => { newArr.push(arr[pos]) })

    return newArr
}

function shuffleArray(arr: any[]) {
    for (var i = arr.length - 1; i > 0; i--) {
        var j = Math.floor(Math.random() * (i + 1));
        var temp = arr[i];
        arr[i] = arr[j];
        arr[j] = temp;
    }
}

function generateRandom8DigitNumber() {
    const min = 10000000; // Smallest 8-digit number
    const max = 99999999; // Largest 8-digit number
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

async function GenerateVideo(args: GeneratorParams) {
    const { videoParams, twitchParams, textParams } = args

    const quality = videoParams.quality
    const height = videoParams.height
    const width = videoParams.width
    const numClips = twitchParams.numClips
    const filter = twitchParams.filter
    const username = twitchParams.username
    var order = videoParams.order ?? 'random'

    if (order instanceof Array) {
        if (order.length != numClips) {
            throw Error("Unmatched number of orders and videos")
        }
        order = order.map((num) => num - 1)
        console.log(order)
    } else {
        if (order == "random") {
            order = [...Array(numClips).keys()];
            shuffleArray(order)
        }
        else if (order == 'reverse') {
            order = [...Array(numClips).keys()].reverse();
        }
        else if (order == 'normal') {
            order = [...Array(numClips).keys()];
        }
        else {
            throw Error(`Invalid order argument ${order}`)
        }
    }


    if (!(textParams.clipNameParams instanceof Array)) {
        textParams.clipNameParams = [textParams.clipNameParams]
    }

    if (!(textParams.numberParams instanceof Array)) {
        textParams.numberParams = [textParams.numberParams]
    }

    const valid = new Set([1080, 720, 480, 360])
    if (valid.has(quality) == false) {
        throw Error("Invalid quality: " + quality)
    }
    const nodeArray = await getTopClips(username, filter, numClips) as Node[]
    console.log('Fetched top clips')
    var clipPathArray = await Promise.all(nodeArray.map(async (node: Node, index: number) => await GetLinkFromSlug(node.slug, quality, index)))
    console.log('Downloaded top clips')
    clipPathArray = reorderArray(order, clipPathArray)
    console.log('reordered clip array')
    var backGroundContext = preRenderBackground(width, height, numClips, username, filter, textParams.numberParams, textParams.titleParams)
    console.log('Rendered BG')
    var overlayPaths = await preRenderTitles(backGroundContext, width, nodeArray, textParams.clipNameParams, order)
    console.log('Rendered Titles')
    var scaledPaths = await applyOverlays(clipPathArray, overlayPaths, width, height)
    console.log('Scaled and overlayed')
    var finalPath = await concatVideos(scaledPaths, args.outPath)
    console.log('concat and done')
}

interface TwitchParams {
    username: string,
    filter: Filter,
    numClips: number,
}

interface VideoParams {
    width: number,
    height: number,
    quality: number,
    order?: number[] | "random" | "reverse" | "normal"
}

interface BaseTextParams {
    font: string,
    fontSize: number,
    color: string
}

interface TextParams {
    titleParams: BaseTextParams,
    numberParams: BaseTextParams | BaseTextParams[],
    clipNameParams: BaseTextParams | BaseTextParams[]
}

interface GeneratorParams {
    twitchParams: TwitchParams,
    videoParams: VideoParams,
    textParams: TextParams,
    outPath: string
}
//Top 5 Jynxzi Clips All Time #jynxzir6 #jynxzi #jynxziclips #clashroyale #abcxyz #justchatting #r6s
let params = {
    outPath: "hasanabi",
    twitchParams:
        {
            username: 'hasanabi',
            filter: Filter.ALL_TIME,
            numClips: 4
        } as TwitchParams,
    videoParams:
        {
            quality: 480,
            height: 1920,
            width: 1080,
            order: [2, 4, 3, 1],
        } as VideoParams,
    textParams:
        {
            titleParams:
                {
                    fontSize: 70,
                    font: 'Arial',
                    color: 'white'
                } as BaseTextParams,
            numberParams:
                [{
                    fontSize: 46,
                    font: 'Arial',
                    color: 'gold'
                },
                {
                    fontSize: 46,
                    font: 'Arial',
                    color: '#ADEBB3'
                },
                {
                    fontSize: 46,
                    font: 'Arial',
                    color: 'orange'
                },
                {
                    fontSize: 46,
                    font: 'Arial',
                    color: 'white'
                },
                {
                    fontSize: 46,
                    font: 'Arial',
                    color: 'white'
                }] as BaseTextParams[],
            clipNameParams:
                [{
                    fontSize: 46,
                    font: 'Arial',
                    color: 'gold'
                },
                {
                    fontSize: 46,
                    font: 'Arial',
                    color: '#ADEBB3'
                },
                {
                    fontSize: 46,
                    font: 'Arial',
                    color: 'orange'
                },
                {
                    fontSize: 46,
                    font: 'Arial',
                    color: 'white'
                },
                {
                    fontSize: 46,
                    font: 'Arial',
                    color: 'white'
                }] as BaseTextParams[]
        } as TextParams
} as GeneratorParams

let filters = [Filter.LAST_WEEK, Filter.LAST_MONTH, Filter.ALL_TIME]
// const delay = (ms: number) => new Promise(res => setTimeout(res, ms * 1000));
for (let i = 0; i < 3; i++) {
    params.outPath = params.outPath + (filters[i] as Filter).toString()
    params.twitchParams.filter = filters[i] as Filter
    if (i >= 1) {
        params.twitchParams.numClips = 5
        params.videoParams.order = [2, 4, 3, 5, 1]
    }
    await GenerateVideo(params)
    // await delay(60);
}